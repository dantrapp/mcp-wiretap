# Changelog

## 0.2.0

- Add `report` command: tools exposed with a description and schema check, per-tool latency and errors, repeated-call (polling) detection, unanswered requests, and a call timeline. Markdown or JSON.
- Document wrapping remote HTTP MCP servers through mcp-remote.
- Fix the startup banner always showing the default database path when `--db` was set.
- Add a test that runs the proxy against a small fake MCP server.

## 0.1.0

Initial release.

- Transparent stdio proxy for any MCP server
- JSON-RPC message parsing with request/response correlation
- SQLite logging with session management
- Real-time color-coded terminal display (compact + verbose modes)
- Latency calculation by matching request/response IDs
- JSON and CSV export
- Session list, replay, and search
- Works via `npx mcp-wiretap` with zero install
- Drop-in wrapper for Claude Desktop, Cursor, and Claude Code configs
