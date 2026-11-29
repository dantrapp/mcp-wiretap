// Minimal stdio MCP server used only by tests.
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let polls = 0;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  const ok = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
  if (msg.method === "initialize") return ok({ protocolVersion: "2025-06-18", serverInfo: { name: "fake", version: "1.0" }, capabilities: { tools: {} } });
  if (msg.method === "tools/list") return ok({ tools: [
    { name: "run_task", description: "Hand a task to an agent and return a task id to check later.", inputSchema: { type: "object", properties: { agent: { type: "string", description: "Agent id" }, prompt: { type: "string" } }, required: ["agent", "prompt"] } },
    { name: "get_task", description: "Status", inputSchema: { type: "object", properties: { task_id: { type: "string" } } } },
  ] });
  if (msg.method === "tools/call") {
    const name = msg.params.name;
    if (name === "run_task") return ok({ content: [{ type: "text", text: '{"task_id":"t1"}' }] });
    if (name === "get_task") { polls++; return ok({ content: [{ type: "text", text: polls < 4 ? '{"status":"waiting_for_approval"}' : '{"status":"done"}' }] }); }
    return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown tool" } });
  }
});
