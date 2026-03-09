/**
 * sessions.ts — Session list, replay, and search commands
 */

import chalk from "chalk";
import { WiretapLogger } from "./logger.js";
import { displayEvent } from "./display.js";

/**
 * List all recorded sessions
 */
export function listSessions(dbPath?: string): void {
  const logger = new WiretapLogger(dbPath);
  const sessions = logger.listSessions();

  if (sessions.length === 0) {
    process.stderr.write("No sessions recorded yet.\n");
    logger.close();
    return;
  }

  process.stderr.write(`\n  ${chalk.bold("Recorded Sessions")}\n`);
  process.stderr.write(`  ${chalk.gray("─".repeat(70))}\n\n`);

  for (const session of sessions) {
    const id = session.sessionId.slice(0, 8);
    const date = new Date(session.startedAt).toLocaleString();
    const count = session.eventCount ?? 0;

    process.stderr.write(
      `  ${chalk.yellow(id)}  ${chalk.gray(date)}  ${count} events  ${chalk.gray(session.serverCommand)}\n`
    );
  }

  process.stderr.write("\n");
  logger.close();
}

/**
 * Replay a session's events in the terminal
 */
export function replaySession(sessionId: string, dbPath?: string, verbose = false): void {
  const logger = new WiretapLogger(dbPath);

  // Support short session IDs (first 8 chars)
  const sessions = logger.listSessions();
  const match = sessions.find(
    (s) => s.sessionId === sessionId || s.sessionId.startsWith(sessionId)
  );

  if (!match) {
    process.stderr.write(`Session "${sessionId}" not found.\n`);
    logger.close();
    process.exit(1);
  }

  const events = logger.getSessionEvents(match.sessionId);

  process.stderr.write(`\n  ${chalk.bold("Replaying session")} ${chalk.yellow(match.sessionId.slice(0, 8))}\n`);
  process.stderr.write(`  ${chalk.gray("server:")} ${match.serverCommand}\n`);
  process.stderr.write(`  ${chalk.gray("started:")} ${new Date(match.startedAt).toLocaleString()}\n`);
  process.stderr.write(`  ${chalk.gray("events:")} ${events.length}\n`);
  process.stderr.write(`  ${chalk.gray("─".repeat(50))}\n\n`);

  for (const event of events) {
    displayEvent(
      {
        direction: event.direction as "client→server" | "server→client",
        timestamp: event.timestamp,
        jsonrpcId: event.jsonrpc_id ? (isNaN(Number(event.jsonrpc_id)) ? event.jsonrpc_id : Number(event.jsonrpc_id)) : null,
        method: event.method,
        toolName: event.tool_name,
        params: event.params || "",
        payloadBytes: event.payload_bytes,
        latencyMs: event.latency_ms,
        sessionId: event.session_id,
      },
      { verbose }
    );
  }

  process.stderr.write(`\n  ${chalk.gray("─".repeat(50))}\n`);
  process.stderr.write(`  ${chalk.gray("replay complete —")} ${events.length} ${chalk.gray("events")}\n\n`);
  logger.close();
}

/**
 * Search across all sessions for a term
 */
export function searchEvents(query: string, dbPath?: string, verbose = false): void {
  const logger = new WiretapLogger(dbPath);
  const events = logger.searchEvents(query);

  if (events.length === 0) {
    process.stderr.write(`No events matching "${query}".\n`);
    logger.close();
    return;
  }

  process.stderr.write(`\n  ${chalk.bold("Search results for")} "${query}" ${chalk.gray(`(${events.length} matches)`)}\n`);
  process.stderr.write(`  ${chalk.gray("─".repeat(50))}\n\n`);

  for (const event of events) {
    displayEvent(
      {
        direction: event.direction as "client→server" | "server→client",
        timestamp: event.timestamp,
        jsonrpcId: event.jsonrpc_id ? (isNaN(Number(event.jsonrpc_id)) ? event.jsonrpc_id : Number(event.jsonrpc_id)) : null,
        method: event.method,
        toolName: event.tool_name,
        params: event.params || "",
        payloadBytes: event.payload_bytes,
        latencyMs: event.latency_ms,
        sessionId: event.session_id,
      },
      { verbose }
    );
  }

  process.stderr.write("\n");
  logger.close();
}
