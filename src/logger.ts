/**
 * logger.ts — SQLite write layer
 *
 * Creates and manages the SQLite database for storing MCP traffic logs.
 * Uses better-sqlite3 for synchronous writes (no missed events, even on crash).
 * WAL mode for concurrent reads during export.
 */

import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import type { CorrelatedEvent } from "./parser.js";

const DEFAULT_DB_DIR = path.join(os.homedir(), ".mcp-wiretap");
const DEFAULT_DB_PATH = path.join(DEFAULT_DB_DIR, "wiretap.db");

export interface SessionInfo {
  sessionId: string;
  startedAt: string;
  serverCommand: string;
  eventCount?: number;
}

export interface LoggedEvent {
  id: number;
  timestamp: string;
  direction: string;
  jsonrpc_id: string | null;
  method: string | null;
  tool_name: string | null;
  params: string | null;
  latency_ms: number | null;
  payload_bytes: number;
  session_id: string;
}

export class WiretapLogger {
  private db: Database.Database;
  private insertStmt: Database.Statement;
  readonly sessionId: string;

  constructor(dbPath?: string) {
    const resolvedPath = dbPath || DEFAULT_DB_PATH;
    const dir = path.dirname(resolvedPath);

    // Ensure the directory exists
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new Database(resolvedPath);
    this.sessionId = crypto.randomUUID();

    // Enable WAL mode for concurrent read during export
    this.db.pragma("journal_mode = WAL");

    // Create tables
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        direction TEXT NOT NULL,
        jsonrpc_id TEXT,
        method TEXT,
        tool_name TEXT,
        params TEXT,
        latency_ms INTEGER,
        payload_bytes INTEGER NOT NULL,
        session_id TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        server_command TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id);
      CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
      CREATE INDEX IF NOT EXISTS idx_events_method ON events(method);
      CREATE INDEX IF NOT EXISTS idx_events_tool_name ON events(tool_name);
    `);

    // Prepare the insert statement for fast repeated inserts
    this.insertStmt = this.db.prepare(`
      INSERT INTO events (timestamp, direction, jsonrpc_id, method, tool_name, params, latency_ms, payload_bytes, session_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  /**
   * Record this session in the sessions table
   */
  startSession(serverCommand: string): void {
    this.db
      .prepare("INSERT INTO sessions (session_id, started_at, server_command) VALUES (?, ?, ?)")
      .run(this.sessionId, new Date().toISOString(), serverCommand);
  }

  /**
   * Log a correlated event to SQLite
   */
  logEvent(event: CorrelatedEvent): void {
    this.insertStmt.run(
      event.timestamp,
      event.direction,
      event.jsonrpcId != null ? String(event.jsonrpcId) : null,
      event.method,
      event.toolName,
      event.params,
      event.latencyMs,
      event.payloadBytes,
      event.sessionId
    );
  }

  /**
   * Get all events for a session
   */
  getSessionEvents(sessionId?: string): LoggedEvent[] {
    const sid = sessionId || this.sessionId;
    return this.db
      .prepare("SELECT * FROM events WHERE session_id = ? ORDER BY timestamp ASC")
      .all(sid) as LoggedEvent[];
  }

  /**
   * Get all events across all sessions
   */
  getAllEvents(): LoggedEvent[] {
    return this.db.prepare("SELECT * FROM events ORDER BY timestamp ASC").all() as LoggedEvent[];
  }

  /**
   * List all recorded sessions
   */
  listSessions(): SessionInfo[] {
    return this.db
      .prepare(
        `SELECT s.session_id as sessionId, s.started_at as startedAt, s.server_command as serverCommand,
                COUNT(e.id) as eventCount
         FROM sessions s
         LEFT JOIN events e ON s.session_id = e.session_id
         GROUP BY s.session_id
         ORDER BY s.started_at DESC`
      )
      .all() as SessionInfo[];
  }

  /**
   * Search events by method or tool name across all sessions
   */
  searchEvents(query: string): LoggedEvent[] {
    return this.db
      .prepare(
        `SELECT * FROM events
         WHERE method LIKE ? OR tool_name LIKE ? OR params LIKE ?
         ORDER BY timestamp ASC`
      )
      .all(`%${query}%`, `%${query}%`, `%${query}%`) as LoggedEvent[];
  }

  /**
   * Close the database connection
   */
  close(): void {
    this.db.close();
  }

  /**
   * Get the path to the database
   */
  static get defaultDbPath(): string {
    return DEFAULT_DB_PATH;
  }
}
