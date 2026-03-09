/**
 * export.ts — JSON/CSV export commands
 *
 * Export logged events from SQLite to JSON or CSV format.
 */

import fs from "node:fs";
import { WiretapLogger, type LoggedEvent } from "./logger.js";

export type ExportFormat = "json" | "csv";

export interface ExportOptions {
  format: ExportFormat;
  output?: string;
  all?: boolean;
  sessionId?: string;
  dbPath?: string;
}

/**
 * Convert events to CSV string
 */
function eventsToCSV(events: LoggedEvent[]): string {
  const headers = [
    "id",
    "timestamp",
    "direction",
    "jsonrpc_id",
    "method",
    "tool_name",
    "params",
    "latency_ms",
    "payload_bytes",
    "session_id",
  ];

  const rows = events.map((e) => {
    return [
      e.id,
      e.timestamp,
      `"${e.direction}"`,
      e.jsonrpc_id ?? "",
      e.method ?? "",
      e.tool_name ?? "",
      `"${(e.params ?? "").replace(/"/g, '""')}"`,
      e.latency_ms ?? "",
      e.payload_bytes,
      e.session_id,
    ].join(",");
  });

  return [headers.join(","), ...rows].join("\n") + "\n";
}

/**
 * Export events to a file or stdout
 */
export function exportEvents(options: ExportOptions): void {
  const logger = new WiretapLogger(options.dbPath);

  let events: LoggedEvent[];
  if (options.all) {
    events = logger.getAllEvents();
  } else if (options.sessionId) {
    events = logger.getSessionEvents(options.sessionId);
  } else {
    // Get the most recent session
    const sessions = logger.listSessions();
    if (sessions.length === 0) {
      process.stderr.write("No sessions found.\n");
      logger.close();
      process.exit(1);
    }
    events = logger.getSessionEvents(sessions[0].sessionId);
  }

  let output: string;
  if (options.format === "csv") {
    output = eventsToCSV(events);
  } else {
    output = JSON.stringify(events, null, 2) + "\n";
  }

  if (options.output) {
    fs.writeFileSync(options.output, output, "utf-8");
    process.stderr.write(`Exported ${events.length} events to ${options.output}\n`);
  } else {
    // Write to stdout (this is fine — export is a standalone command, not a proxy)
    process.stdout.write(output);
  }

  logger.close();
}
