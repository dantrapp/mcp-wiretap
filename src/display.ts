/**
 * display.ts — Terminal output formatting
 *
 * CRITICAL: All output goes to stderr. NEVER write to stdout.
 * stdout is the MCP protocol channel. Writing to stdout would corrupt
 * MCP messages and break the client-server communication.
 *
 * Color coding:
 *   Green arrows (──▶) for client→server requests
 *   Blue arrows (◀──) for server→client responses
 */

import chalk from "chalk";
import type { CorrelatedEvent } from "./parser.js";

export interface DisplayOptions {
  verbose: boolean;
  quiet: boolean;
  noColor: boolean;
  maxPayload: number | null;
  filter: string | null;
}

const DEFAULT_OPTIONS: DisplayOptions = {
  verbose: false,
  quiet: false,
  noColor: false,
  maxPayload: null,
  filter: null,
};

/**
 * Format a timestamp for display (HH:MM:SS.mmm)
 */
function formatTime(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${h}:${m}:${s}.${ms}`;
}

/**
 * Truncate a string with ellipsis if it exceeds maxLen
 */
function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + "...";
}

/**
 * Format a payload size in human-readable form
 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Display a single event to stderr in compact mode
 */
function displayCompact(event: CorrelatedEvent, opts: DisplayOptions): void {
  const time = formatTime(event.timestamp);
  const isRequest = event.direction === "client→server";

  let arrow: string;
  let dirLabel: string;
  if (isRequest) {
    arrow = opts.noColor ? "──▶" : chalk.green("──▶");
    dirLabel = "";
  } else {
    arrow = opts.noColor ? "◀──" : chalk.blue("◀──");
    dirLabel = "";
  }

  const method = event.method || "";
  const tool = event.toolName ? `  ${event.toolName}` : "";
  const latency = event.latencyMs != null ? `  ${event.latencyMs}ms` : "";

  // For responses, show payload summary
  let payload = "";
  if (!isRequest && event.params) {
    try {
      const parsed = JSON.parse(event.params);
      if (parsed.result) {
        if (typeof parsed.result === "object" && parsed.result.content) {
          payload = `  (${formatBytes(event.payloadBytes)})`;
        } else if (typeof parsed.result === "object") {
          const keys = Object.keys(parsed.result);
          if (parsed.result.tools) {
            payload = `  (${parsed.result.tools.length} tools)`;
          } else {
            payload = `  (${formatBytes(event.payloadBytes)})`;
          }
        } else {
          payload = `  (ok)`;
        }
      } else if (parsed.error) {
        const errMsg = parsed.error.message || "error";
        payload = opts.noColor ? `  ERROR: ${errMsg}` : `  ${chalk.red("ERROR:")} ${errMsg}`;
      }
    } catch {
      payload = `  (${formatBytes(event.payloadBytes)})`;
    }
  }

  // For requests, show abbreviated params
  if (isRequest && event.params && event.method === "tools/call") {
    try {
      const parsed = JSON.parse(event.params);
      if (parsed.params?.arguments) {
        const argsStr = JSON.stringify(parsed.params.arguments);
        payload = `  ${truncate(argsStr, 60)}`;
      }
    } catch {
      // ignore
    }
  }

  const methodDisplay = opts.noColor ? method : (isRequest ? chalk.green(method) : chalk.blue(method));
  const toolDisplay = opts.noColor ? tool : chalk.yellow(tool);
  const latencyDisplay = opts.noColor ? latency : chalk.gray(latency);
  const timeDisplay = opts.noColor ? time : chalk.gray(time);

  // CRITICAL: Write to stderr, NEVER stdout
  process.stderr.write(`${timeDisplay} ${arrow} ${methodDisplay}${toolDisplay}${payload}${latencyDisplay}\n`);
}

/**
 * Display a single event to stderr in verbose mode
 */
function displayVerbose(event: CorrelatedEvent, opts: DisplayOptions): void {
  const time = formatTime(event.timestamp);
  const isRequest = event.direction === "client→server";

  let arrow: string;
  if (isRequest) {
    arrow = opts.noColor ? "──▶" : chalk.green("──▶");
  } else {
    arrow = opts.noColor ? "◀──" : chalk.blue("◀──");
  }

  const method = event.method || "(response)";
  const methodDisplay = opts.noColor ? method : (isRequest ? chalk.green(method) : chalk.blue(method));
  const timeDisplay = opts.noColor ? time : chalk.gray(time);

  // CRITICAL: Write to stderr, NEVER stdout
  process.stderr.write(`${timeDisplay} ${arrow} ${methodDisplay}\n`);

  if (event.toolName) {
    process.stderr.write(`  tool: ${event.toolName}\n`);
  }

  if (event.latencyMs != null) {
    process.stderr.write(`  latency: ${event.latencyMs}ms\n`);
  }

  if (event.params) {
    try {
      const parsed = JSON.parse(event.params);
      let displayPayload: string;

      if (isRequest && parsed.params) {
        displayPayload = JSON.stringify(parsed.params, null, 2);
      } else if (!isRequest && (parsed.result || parsed.error)) {
        displayPayload = JSON.stringify(parsed.result || parsed.error, null, 2);
      } else {
        displayPayload = JSON.stringify(parsed, null, 2);
      }

      if (opts.maxPayload && displayPayload.length > opts.maxPayload) {
        displayPayload = truncate(displayPayload, opts.maxPayload);
      }

      const indented = displayPayload
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");

      process.stderr.write(`${indented}\n`);
    } catch {
      process.stderr.write(`  ${event.params}\n`);
    }
  }

  process.stderr.write("\n");
}

/**
 * Display a single event. Respects quiet/verbose/filter settings.
 */
export function displayEvent(event: CorrelatedEvent, opts: Partial<DisplayOptions> = {}): void {
  const options = { ...DEFAULT_OPTIONS, ...opts };

  // Quiet mode — no terminal output
  if (options.quiet) return;

  // Method filter
  if (options.filter && event.method && !event.method.includes(options.filter)) {
    return;
  }

  if (options.verbose) {
    displayVerbose(event, options);
  } else {
    displayCompact(event, options);
  }
}

/**
 * Display a startup banner
 */
export function displayBanner(serverCommand: string, sessionId: string, dbPath: string): void {
  const header = chalk.bold("mcp-wiretap");
  const dim = chalk.gray;
  process.stderr.write(`\n  ${header} ${dim("v0.1.0")}\n`);
  process.stderr.write(`  ${dim("session:")} ${sessionId.slice(0, 8)}\n`);
  process.stderr.write(`  ${dim("server:")}  ${serverCommand}\n`);
  process.stderr.write(`  ${dim("db:")}      ${dbPath}\n`);
  process.stderr.write(`  ${dim("─".repeat(50))}\n\n`);
}

/**
 * Display a shutdown summary
 */
export function displayShutdown(eventCount: number, sessionId: string): void {
  const dim = chalk.gray;
  process.stderr.write(`\n  ${dim("─".repeat(50))}\n`);
  process.stderr.write(`  ${dim("session")} ${sessionId.slice(0, 8)} ${dim("ended —")} ${eventCount} ${dim("events logged")}\n\n`);
}
