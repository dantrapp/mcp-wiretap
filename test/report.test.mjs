import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("report summarizes tools, calls, errors and polling", async () => {
  const db = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wt-")), "t.db");
  const proc = spawn("node", ["dist/index.js", "--quiet", "--db", db, "--", "node", "test/fake-server.mjs"], { stdio: ["pipe", "pipe", "inherit"] });
  const msgs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "run_task", arguments: { agent: "a1", prompt: "hi" } } },
    ...[4, 5, 6, 7].map((id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "get_task", arguments: { task_id: "t1" } } })),
    { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "nope", arguments: {} } },
  ];
  let got = 0;
  const done = new Promise((resolve) => proc.stdout.on("data", (d) => { got += d.toString().split("\n").filter(Boolean).length; if (got >= msgs.length) resolve(); }));
  for (const m of msgs) proc.stdin.write(JSON.stringify(m) + "\n");
  await done;
  proc.kill();
  await new Promise((r) => proc.on("exit", r));

  const md = execFileSync("node", ["dist/index.js", "report", "--db", db]).toString();
  assert.match(md, /## Tools exposed \(2\)/);
  assert.match(md, /\| get_task \| 6 \| 1 \| 0 \|/);
  assert.match(md, /very short description; 1 param\(s\) without description; no required params declared/);
  assert.match(md, /`get_task` called 4 times in a row/);
  assert.match(md, /\| nope \| 1 \| 1 \|/);

  const json = JSON.parse(execFileSync("node", ["dist/index.js", "report", "--format", "json", "--db", db]).toString());
  assert.equal(json.calls.length, 6);
  assert.equal(json.serverInfo.name, "fake");
});
