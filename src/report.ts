/**
 * report.ts — summarize a recorded session
 *
 * Reads one session from SQLite and prints a Markdown (or JSON) report:
 * the tools the server exposed and how well they are described, every
 * tool call with latency and errors, and repeated calls that look like
 * polling (for example a client checking on a long-running task).
 */

import fs from "node:fs";
import { WiretapLogger, type LoggedEvent } from "./logger.js";

export interface ReportOptions {
  sessionId?: string;
  dbPath?: string;
  format?: "md" | "json";
  output?: string;
  pollThreshold?: number;
}

interface ToolDef {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, { type?: string; description?: string }>;
    required?: string[];
  };
  annotations?: Record<string, unknown>;
}

export interface ToolAudit {
  name: string;
  descriptionChars: number;
  params: number;
  requiredParams: number;
  paramsWithoutDescription: string[];
  annotations: string[];
  issues: string[];
}

export interface CallStat {
  tool: string;
  calls: number;
  errors: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  avgResponseBytes: number | null;
}

export interface PollRun {
  tool: string;
  calls: number;
  firstAt: string;
  lastAt: string;
  spanSeconds: number;
  args: string;
}

export interface CallRecord {
  at: string;
  tool: string;
  args: string;
  latencyMs: number | null;
  responseBytes: number | null;
  error: string | null;
}

export interface SessionReport {
  sessionId: string;
  serverCommand: string | null;
  startedAt: string | null;
  events: number;
  serverInfo: unknown;
  tools: ToolAudit[];
  callStats: CallStat[];
  calls: CallRecord[];
  pollRuns: PollRun[];
  unansweredRequests: { method: string; tool: string | null; at: string }[];
}

function safeParse(raw: string | null): any {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function shortJson(value: unknown, max = 120): string {
  const s = JSON.stringify(value ?? {});
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function auditTool(t: ToolDef): ToolAudit {
  const props = t.inputSchema?.properties ?? {};
  const names = Object.keys(props);
  const missing = names.filter((n) => !props[n]?.description);
  const issues: string[] = [];
  const descLen = (t.description ?? "").trim().length;
  if (descLen === 0) issues.push("no description");
  else if (descLen < 40) issues.push("very short description");
  if (missing.length > 0) issues.push(`${missing.length} param(s) without description`);
  if (names.length > 0 && !(t.inputSchema?.required?.length)) issues.push("no required params declared");
  return {
    name: t.name,
    descriptionChars: descLen,
    params: names.length,
    requiredParams: t.inputSchema?.required?.length ?? 0,
    paramsWithoutDescription: missing,
    annotations: Object.keys(t.annotations ?? {}),
    issues,
  };
}

/** Errors come back either as a JSON-RPC error or as a tool result flagged isError. */
function responseError(msg: any): string | null {
  if (!msg) return null;
  if (msg.error) return `${msg.error.code ?? ""} ${msg.error.message ?? "error"}`.trim();
  if (msg.result?.isError) {
    const text = msg.result.content?.find?.((c: any) => c.type === "text")?.text;
    return text ? String(text).slice(0, 160) : "isError";
  }
  return null;
}

export function buildReport(events: LoggedEvent[], meta: { sessionId: string; serverCommand: string | null; startedAt: string | null }, pollThreshold = 3): SessionReport {
  const requests = new Map<string, { ev: LoggedEvent; msg: any }>();
  const calls: CallRecord[] = [];
  let tools: ToolAudit[] = [];
  let serverInfo: unknown = null;

  for (const ev of events) {
    const msg = safeParse(ev.params);
    if (!msg) continue;
    const isReq = typeof msg.method === "string" && msg.id !== undefined;
    const isRes = msg.method === undefined && ("result" in msg || "error" in msg);

    if (isReq) {
      requests.set(`${ev.direction}|${String(msg.id)}`, { ev, msg });
      continue;
    }
    if (!isRes) continue;

    // A response travels the opposite way from its request.
    const reqDir = ev.direction === "server→client" ? "client→server" : "server→client";
    const key = `${reqDir}|${String(msg.id)}`;
    const req = requests.get(key);
    if (!req) continue;
    requests.delete(key);

    if (req.msg.method === "initialize") serverInfo = msg.result?.serverInfo ?? null;
    if (req.msg.method === "tools/list" && Array.isArray(msg.result?.tools)) {
      tools = (msg.result.tools as ToolDef[]).map(auditTool);
    }
    if (req.msg.method === "tools/call") {
      calls.push({
        at: req.ev.timestamp,
        tool: req.msg.params?.name ?? "?",
        args: shortJson(req.msg.params?.arguments),
        latencyMs: ev.latency_ms,
        responseBytes: ev.payload_bytes,
        error: responseError(msg),
      });
    }
  }

  const unansweredRequests = [...requests.values()]
    .filter((r) => r.ev.direction === "client→server")
    .map((r) => ({ method: r.msg.method, tool: r.msg.params?.name ?? null, at: r.ev.timestamp }));

  // Per-tool stats
  const byTool = new Map<string, CallRecord[]>();
  for (const c of calls) byTool.set(c.tool, [...(byTool.get(c.tool) ?? []), c]);
  const callStats: CallStat[] = [...byTool.entries()].map(([tool, cs]) => {
    const lat = cs.map((c) => c.latencyMs).filter((x): x is number => x != null);
    const bytes = cs.map((c) => c.responseBytes).filter((x): x is number => x != null);
    return {
      tool,
      calls: cs.length,
      errors: cs.filter((c) => c.error).length,
      p50Ms: percentile(lat, 50),
      p95Ms: percentile(lat, 95),
      maxMs: lat.length ? Math.max(...lat) : null,
      avgResponseBytes: bytes.length ? Math.round(bytes.reduce((a, b) => a + b, 0) / bytes.length) : null,
    };
  }).sort((a, b) => b.calls - a.calls);

  // Polling: the same tool with the same arguments called back to back
  const pollRuns: PollRun[] = [];
  let run: CallRecord[] = [];
  const flush = () => {
    if (run.length >= pollThreshold) {
      const first = run[0], last = run[run.length - 1];
      pollRuns.push({
        tool: first.tool,
        calls: run.length,
        firstAt: first.at,
        lastAt: last.at,
        spanSeconds: Math.round((Date.parse(last.at) - Date.parse(first.at)) / 1000),
        args: first.args,
      });
    }
    run = [];
  };
  for (const c of calls) {
    if (run.length && (run[0].tool !== c.tool || run[0].args !== c.args)) flush();
    run.push(c);
  }
  flush();

  return {
    sessionId: meta.sessionId,
    serverCommand: meta.serverCommand,
    startedAt: meta.startedAt,
    events: events.length,
    serverInfo,
    tools,
    callStats,
    calls,
    pollRuns,
    unansweredRequests,
  };
}

const ms = (v: number | null) => (v == null ? "-" : `${v} ms`);

export function renderMarkdown(r: SessionReport): string {
  const lines: string[] = [];
  lines.push(`# MCP session report`);
  lines.push("");
  lines.push(`- Session: \`${r.sessionId}\``);
  if (r.serverCommand) lines.push(`- Server: \`${r.serverCommand}\``);
  if (r.startedAt) lines.push(`- Started: ${r.startedAt}`);
  if (r.serverInfo) lines.push(`- Server info: \`${JSON.stringify(r.serverInfo)}\``);
  lines.push(`- Events recorded: ${r.events}`);
  lines.push("");

  lines.push(`## Tools exposed (${r.tools.length})`);
  lines.push("");
  if (r.tools.length) {
    lines.push("| Tool | Description chars | Params | Required | Annotations | Issues |");
    lines.push("|---|---:|---:|---:|---|---|");
    for (const t of r.tools) {
      lines.push(`| ${t.name} | ${t.descriptionChars} | ${t.params} | ${t.requiredParams} | ${t.annotations.join(", ") || "-"} | ${t.issues.join("; ") || "-"} |`);
    }
  } else {
    lines.push("No tools/list response recorded.");
  }
  lines.push("");

  lines.push(`## Calls by tool`);
  lines.push("");
  if (r.callStats.length) {
    lines.push("| Tool | Calls | Errors | p50 | p95 | Max | Avg response |");
    lines.push("|---|---:|---:|---:|---:|---:|---:|");
    for (const s of r.callStats) {
      lines.push(`| ${s.tool} | ${s.calls} | ${s.errors} | ${ms(s.p50Ms)} | ${ms(s.p95Ms)} | ${ms(s.maxMs)} | ${s.avgResponseBytes ?? "-"} B |`);
    }
  } else {
    lines.push("No tool calls recorded.");
  }
  lines.push("");

  lines.push(`## Repeated calls (possible polling)`);
  lines.push("");
  if (r.pollRuns.length) {
    for (const p of r.pollRuns) {
      lines.push(`- \`${p.tool}\` called ${p.calls} times in a row over ${p.spanSeconds}s with \`${p.args}\``);
    }
  } else {
    lines.push("None.");
  }
  lines.push("");

  if (r.unansweredRequests.length) {
    lines.push(`## Requests with no response`);
    lines.push("");
    for (const u of r.unansweredRequests) lines.push(`- ${u.at} \`${u.method}\`${u.tool ? ` (${u.tool})` : ""}`);
    lines.push("");
  }

  lines.push(`## Call timeline`);
  lines.push("");
  if (r.calls.length) {
    lines.push("| Time | Tool | Args | Latency | Response | Error |");
    lines.push("|---|---|---|---:|---:|---|");
    for (const c of r.calls) {
      const err = c.error ? c.error.replace(/\|/g, "\\|") : "-";
      lines.push(`| ${c.at.slice(11, 23)} | ${c.tool} | \`${c.args.replace(/\|/g, "\\|")}\` | ${ms(c.latencyMs)} | ${c.responseBytes ?? "-"} B | ${err} |`);
    }
  } else {
    lines.push("No tool calls recorded.");
  }
  lines.push("");
  return lines.join("\n");
}

export function reportSession(options: ReportOptions): void {
  const logger = new WiretapLogger(options.dbPath);
  const sessions = logger.listSessions();
  const session = options.sessionId
    ? sessions.find((s) => s.sessionId === options.sessionId)
    : sessions[0];
  if (!session) {
    process.stderr.write(options.sessionId ? `Session ${options.sessionId} not found.\n` : "No sessions found.\n");
    logger.close();
    process.exit(1);
  }
  const events = logger.getSessionEvents(session.sessionId);
  logger.close();

  const report = buildReport(events, {
    sessionId: session.sessionId,
    serverCommand: session.serverCommand,
    startedAt: session.startedAt,
  }, options.pollThreshold ?? 3);

  const out = options.format === "json" ? JSON.stringify(report, null, 2) + "\n" : renderMarkdown(report);
  if (options.output) {
    fs.writeFileSync(options.output, out, "utf-8");
    process.stderr.write(`Wrote report for session ${session.sessionId} to ${options.output}\n`);
  } else {
    process.stdout.write(out);
  }
}
