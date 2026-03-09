/**
 * parser.ts — JSON-RPC 2.0 message parsing and request/response correlation
 *
 * Parses raw JSON-RPC messages from the MCP stdio stream.
 * Correlates request/response pairs by ID for latency calculation.
 * Extracts tool names from tools/call requests.
 */

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: string | number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

export type Direction = "client→server" | "server→client";

export interface ParsedMessage {
  raw: string;
  message: JsonRpcMessage;
  direction: Direction;
  timestamp: string;
  payloadBytes: number;
}

export interface CorrelatedEvent {
  direction: Direction;
  timestamp: string;
  jsonrpcId: string | number | null;
  method: string | null;
  toolName: string | null;
  params: string; // JSON string of params or result
  payloadBytes: number;
  latencyMs: number | null;
  sessionId: string;
}

/**
 * Determine if a message is a request (has method)
 */
export function isRequest(msg: JsonRpcMessage): msg is JsonRpcRequest {
  return "method" in msg && msg.method !== undefined;
}

/**
 * Determine if a message is a response (has result or error, no method)
 */
export function isResponse(msg: JsonRpcMessage): msg is JsonRpcResponse {
  return !("method" in msg) && ("result" in msg || "error" in msg);
}

/**
 * Determine if a message is a notification (has method, no id)
 */
export function isNotification(msg: JsonRpcMessage): msg is JsonRpcNotification {
  return "method" in msg && !("id" in msg && msg.id !== undefined);
}

/**
 * Extract the tool name from a tools/call request
 */
export function extractToolName(msg: JsonRpcMessage): string | null {
  if (isRequest(msg) && msg.method === "tools/call" && msg.params) {
    return (msg.params.name as string) || null;
  }
  return null;
}

/**
 * Try to parse a string as a JSON-RPC message.
 * Returns null if parsing fails.
 */
export function tryParseJsonRpc(raw: string): JsonRpcMessage | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.jsonrpc === "2.0") {
      return parsed as JsonRpcMessage;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Correlator tracks in-flight requests and matches them with responses
 * to calculate latency.
 */
export class RequestCorrelator {
  private pending = new Map<string | number, { method: string; toolName: string | null; timestamp: number }>();

  /**
   * Record an outgoing request so we can match its response later.
   */
  trackRequest(id: string | number, method: string, toolName: string | null): void {
    this.pending.set(id, {
      method,
      toolName,
      timestamp: performance.now(),
    });
  }

  /**
   * Match a response to a tracked request.
   * Returns { method, toolName, latencyMs } or null if no match.
   */
  matchResponse(id: string | number): { method: string; toolName: string | null; latencyMs: number } | null {
    const req = this.pending.get(id);
    if (!req) return null;
    this.pending.delete(id);
    return {
      method: req.method,
      toolName: req.toolName,
      latencyMs: Math.round(performance.now() - req.timestamp),
    };
  }

  /**
   * Number of in-flight requests
   */
  get size(): number {
    return this.pending.size;
  }
}

/**
 * Buffer that accumulates partial stdio data and yields complete
 * newline-delimited JSON messages.
 *
 * MCP over stdio uses newline-delimited JSON. A single write() from
 * the OS may contain partial messages, multiple messages, or both.
 */
export class MessageBuffer {
  private buffer = "";

  /**
   * Feed raw data into the buffer. Returns an array of complete
   * raw JSON strings ready for parsing.
   */
  feed(chunk: string): string[] {
    this.buffer += chunk;
    const messages: string[] = [];
    let newlineIdx: number;

    while ((newlineIdx = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, newlineIdx).trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);
      if (line.length > 0) {
        messages.push(line);
      }
    }

    return messages;
  }

  /**
   * Flush any remaining content in the buffer (for shutdown).
   */
  flush(): string | null {
    const remaining = this.buffer.trim();
    this.buffer = "";
    return remaining.length > 0 ? remaining : null;
  }
}
