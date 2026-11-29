/**
 * proxy.ts — stdio interception + forwarding
 *
 * The heart of mcp-wiretap. Spawns the target MCP server as a child process,
 * intercepts all stdin (client→server) and stdout (server→client) traffic,
 * parses JSON-RPC messages, logs them, and forwards everything unmodified.
 *
 * Architecture:
 *   parent stdin → [parse + log] → child stdin
 *   child stdout  → [parse + log] → parent stdout
 *   child stderr  → parent stderr (passthrough, preserves MCP server debug logs)
 */

import { spawn, type ChildProcess } from "node:child_process";
import {
  MessageBuffer,
  RequestCorrelator,
  tryParseJsonRpc,
  isRequest,
  isResponse,
  extractToolName,
  type CorrelatedEvent,
  type Direction,
} from "./parser.js";
import { WiretapLogger } from "./logger.js";
import { displayEvent, displayBanner, displayShutdown, type DisplayOptions } from "./display.js";

export interface ProxyOptions {
  command: string;
  args: string[];
  dbPath?: string;
  displayOptions?: Partial<DisplayOptions>;
}

export class WiretapProxy {
  private child: ChildProcess | null = null;
  private logger: WiretapLogger;
  private correlator = new RequestCorrelator();
  private clientBuffer = new MessageBuffer();
  private serverBuffer = new MessageBuffer();
  private eventCount = 0;
  private displayOptions: Partial<DisplayOptions>;
  private serverCommand: string;
  private dbPath: string;

  constructor(options: ProxyOptions) {
    this.logger = new WiretapLogger(options.dbPath);
    this.dbPath = options.dbPath || WiretapLogger.defaultDbPath;
    this.displayOptions = options.displayOptions || {};
    this.serverCommand = [options.command, ...options.args].join(" ");
  }

  /**
   * Start the proxy. Spawns the child MCP server and begins intercepting.
   */
  start(command: string, args: string[]): void {
    // Record session
    this.logger.startSession(this.serverCommand);

    // Display startup banner
    displayBanner(
      this.serverCommand,
      this.logger.sessionId,
      this.dbPath
    );

    // Spawn the MCP server as a child process
    this.child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    // --- Client → Server (stdin interception) ---
    // Read from our stdin (the MCP client sends data here)
    // Parse, log, and forward to the child's stdin
    process.stdin.on("data", (chunk: Buffer) => {
      const data = chunk.toString("utf-8");

      // Forward the raw data immediately — zero interference
      if (this.child?.stdin?.writable) {
        this.child.stdin.write(chunk);
      }

      // Parse for logging (async from the forwarding perspective)
      const messages = this.clientBuffer.feed(data);
      for (const raw of messages) {
        this.processMessage(raw, "client→server");
      }
    });

    process.stdin.on("end", () => {
      // Client closed stdin — close the child's stdin too
      this.child?.stdin?.end();
    });

    // --- Server → Client (stdout interception) ---
    // Read from child's stdout (the MCP server sends responses here)
    // Parse, log, and forward to our stdout (the MCP client reads from here)
    this.child.stdout?.on("data", (chunk: Buffer) => {
      const data = chunk.toString("utf-8");

      // Forward the raw data immediately — zero interference
      // CRITICAL: This is the ONLY place we write to stdout.
      // It must be the unmodified MCP server output.
      process.stdout.write(chunk);

      // Parse for logging
      const messages = this.serverBuffer.feed(data);
      for (const raw of messages) {
        this.processMessage(raw, "server→client");
      }
    });

    // --- Server stderr → Our stderr (passthrough) ---
    // Preserve the MCP server's debug/error output
    this.child.stderr?.on("data", (chunk: Buffer) => {
      // Pass through to our stderr (where our display output also goes)
      process.stderr.write(chunk);
    });

    // --- Child process lifecycle ---
    this.child.on("error", (err) => {
      process.stderr.write(`\nmcp-wiretap: failed to start server: ${err.message}\n`);
      this.shutdown(1);
    });

    this.child.on("exit", (code, signal) => {
      const exitReason = signal ? `signal ${signal}` : `code ${code}`;
      process.stderr.write(`\nmcp-wiretap: server exited (${exitReason})\n`);
      this.shutdown(code ?? 1);
    });

    // --- Handle our own shutdown ---
    process.on("SIGINT", () => this.shutdown(0));
    process.on("SIGTERM", () => this.shutdown(0));
  }

  /**
   * Process a single parsed message line
   */
  private processMessage(raw: string, direction: Direction): void {
    const msg = tryParseJsonRpc(raw);
    if (!msg) return; // Not valid JSON-RPC, skip

    const now = new Date().toISOString();
    const payloadBytes = Buffer.byteLength(raw, "utf-8");

    if (isRequest(msg)) {
      const toolName = extractToolName(msg);

      // Track for latency correlation
      if (msg.id !== undefined) {
        this.correlator.trackRequest(msg.id, msg.method, toolName);
      }

      const event: CorrelatedEvent = {
        direction,
        timestamp: now,
        jsonrpcId: msg.id ?? null,
        method: msg.method,
        toolName,
        params: raw,
        payloadBytes,
        latencyMs: null,
        sessionId: this.logger.sessionId,
      };

      this.logger.logEvent(event);
      displayEvent(event, this.displayOptions);
      this.eventCount++;
    } else if (isResponse(msg)) {
      let method: string | null = null;
      let toolName: string | null = null;
      let latencyMs: number | null = null;

      // Try to correlate with the original request
      if (msg.id !== undefined) {
        const match = this.correlator.matchResponse(msg.id);
        if (match) {
          method = match.method;
          toolName = match.toolName;
          latencyMs = match.latencyMs;
        }
      }

      const event: CorrelatedEvent = {
        direction,
        timestamp: now,
        jsonrpcId: msg.id ?? null,
        method,
        toolName,
        params: raw,
        payloadBytes,
        latencyMs,
        sessionId: this.logger.sessionId,
      };

      this.logger.logEvent(event);
      displayEvent(event, this.displayOptions);
      this.eventCount++;
    } else {
      // Notification (no id, has method)
      const event: CorrelatedEvent = {
        direction,
        timestamp: now,
        jsonrpcId: null,
        method: (msg as { method?: string }).method || null,
        toolName: null,
        params: raw,
        payloadBytes,
        latencyMs: null,
        sessionId: this.logger.sessionId,
      };

      this.logger.logEvent(event);
      displayEvent(event, this.displayOptions);
      this.eventCount++;
    }
  }

  /**
   * Clean shutdown
   */
  private shutdown(exitCode: number): void {
    // Flush any remaining buffered data
    const clientRemaining = this.clientBuffer.flush();
    if (clientRemaining) this.processMessage(clientRemaining, "client→server");
    const serverRemaining = this.serverBuffer.flush();
    if (serverRemaining) this.processMessage(serverRemaining, "server→client");

    displayShutdown(this.eventCount, this.logger.sessionId);

    // Kill child if still running
    if (this.child && !this.child.killed) {
      this.child.kill("SIGTERM");
    }

    this.logger.close();
    process.exit(exitCode);
  }
}
