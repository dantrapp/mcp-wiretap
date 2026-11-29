/**
 * index.ts — CLI entry point for mcp-wiretap
 *
 * Usage:
 *   npx mcp-wiretap -- <server-command> [server-args...]
 *   npx mcp-wiretap export --format json --output audit.json
 *   npx mcp-wiretap sessions
 *   npx mcp-wiretap replay <session-id>
 *   npx mcp-wiretap search <query>
 */

import { WiretapProxy } from "./proxy.js";
import { exportEvents, type ExportFormat } from "./export.js";
import { listSessions, replaySession, searchEvents } from "./sessions.js";
import { reportSession } from "./report.js";

const VERSION = "0.2.0";

function printUsage(): void {
  process.stderr.write(`
  mcp-wiretap v${VERSION}
  See everything your AI agents do through MCP.

  USAGE

    Wrap an MCP server:
      npx mcp-wiretap [options] -- <server-command> [server-args...]

    Export logs:
      npx mcp-wiretap export [--format json|csv] [--output file] [--all]

    Browse sessions:
      npx mcp-wiretap sessions
      npx mcp-wiretap replay <session-id>
      npx mcp-wiretap search <query>

    Summarize a session (tools exposed, latency, errors, polling):
      npx mcp-wiretap report [session-id] [--format md|json] [--output file]

  OPTIONS

    --db <path>           SQLite database location (default: ~/.mcp-wiretap/wiretap.db)
    --quiet               Suppress terminal output, log only
    --verbose             Show full payloads in terminal
    --filter <method>     Only log specific methods (e.g., tools/call)
    --max-payload <bytes> Truncate logged payloads in display
    --no-color            Disable color output
    --version             Show version
    --help                Show this help

  EXAMPLES

    # Wrap a filesystem MCP server
    npx mcp-wiretap -- npx -y @modelcontextprotocol/server-filesystem ~/Code

    # Verbose output with method filter
    npx mcp-wiretap --verbose --filter tools/call -- npx -y @modelcontextprotocol/server-filesystem ~/Code

    # Export last session to JSON
    npx mcp-wiretap export --format json --output audit.json

    # Search across all sessions
    npx mcp-wiretap search "read_file"

    # Wrap a remote (HTTP) MCP server through mcp-remote, which handles OAuth
    npx mcp-wiretap -- npx -y mcp-remote https://example.com/mcp

    # Markdown report for the last session
    npx mcp-wiretap report --output report.md

`);
}

function parseArgs(argv: string[]): {
  subcommand: string | null;
  serverCommand: string | null;
  serverArgs: string[];
  flags: {
    db?: string;
    quiet: boolean;
    verbose: boolean;
    filter?: string;
    maxPayload?: number;
    noColor: boolean;
    help: boolean;
    version: boolean;
    // export-specific
    format?: string;
    output?: string;
    all: boolean;
    sessionId?: string;
  };
  positionalArgs: string[];
} {
  const flags = {
    quiet: false,
    verbose: false,
    noColor: false,
    help: false,
    version: false,
    all: false,
  } as ReturnType<typeof parseArgs>["flags"];

  const positionalArgs: string[] = [];
  let serverCommand: string | null = null;
  let serverArgs: string[] = [];
  let subcommand: string | null = null;

  // Find the -- separator
  const dashDashIdx = argv.indexOf("--");

  let cliArgs: string[];
  if (dashDashIdx !== -1) {
    cliArgs = argv.slice(0, dashDashIdx);
    const serverParts = argv.slice(dashDashIdx + 1);
    if (serverParts.length > 0) {
      serverCommand = serverParts[0];
      serverArgs = serverParts.slice(1);
    }
  } else {
    cliArgs = argv;
  }

  let i = 0;
  while (i < cliArgs.length) {
    const arg = cliArgs[i];

    switch (arg) {
      case "--db":
        flags.db = cliArgs[++i];
        break;
      case "--quiet":
      case "-q":
        flags.quiet = true;
        break;
      case "--verbose":
      case "-v":
        flags.verbose = true;
        break;
      case "--filter":
        flags.filter = cliArgs[++i];
        break;
      case "--max-payload":
        flags.maxPayload = parseInt(cliArgs[++i], 10);
        break;
      case "--no-color":
        flags.noColor = true;
        break;
      case "--help":
      case "-h":
        flags.help = true;
        break;
      case "--version":
        flags.version = true;
        break;
      case "--format":
      case "-f":
        flags.format = cliArgs[++i];
        break;
      case "--output":
      case "-o":
        flags.output = cliArgs[++i];
        break;
      case "--all":
        flags.all = true;
        break;
      default:
        if (!arg.startsWith("-")) {
          positionalArgs.push(arg);
        }
        break;
    }
    i++;
  }

  // Determine subcommand from first positional arg
  if (positionalArgs.length > 0) {
    const first = positionalArgs[0];
    if (["export", "sessions", "replay", "search", "report"].includes(first)) {
      subcommand = first;
    }
  }

  return { subcommand, serverCommand, serverArgs, flags, positionalArgs };
}

function main(): void {
  const argv = process.argv.slice(2);
  const parsed = parseArgs(argv);

  if (parsed.flags.version) {
    process.stderr.write(`mcp-wiretap v${VERSION}\n`);
    process.exit(0);
  }

  if (parsed.flags.help) {
    printUsage();
    process.exit(0);
  }

  // Handle subcommands
  switch (parsed.subcommand) {
    case "export": {
      exportEvents({
        format: (parsed.flags.format as ExportFormat) || "json",
        output: parsed.flags.output,
        all: parsed.flags.all,
        dbPath: parsed.flags.db,
      });
      return;
    }

    case "sessions": {
      listSessions(parsed.flags.db);
      return;
    }

    case "replay": {
      const sessionId = parsed.positionalArgs[1];
      if (!sessionId) {
        process.stderr.write("Usage: mcp-wiretap replay <session-id>\n");
        process.exit(1);
      }
      replaySession(sessionId, parsed.flags.db, parsed.flags.verbose);
      return;
    }

    case "report": {
      reportSession({
        sessionId: parsed.positionalArgs[1],
        dbPath: parsed.flags.db,
        format: parsed.flags.format === "json" ? "json" : "md",
        output: parsed.flags.output,
      });
      return;
    }

    case "search": {
      const query = parsed.positionalArgs[1];
      if (!query) {
        process.stderr.write("Usage: mcp-wiretap search <query>\n");
        process.exit(1);
      }
      searchEvents(query, parsed.flags.db, parsed.flags.verbose);
      return;
    }
  }

  // Default: proxy mode — need a server command
  if (!parsed.serverCommand) {
    process.stderr.write("Error: No server command provided.\n\n");
    process.stderr.write("Usage: npx mcp-wiretap [options] -- <server-command> [server-args...]\n\n");
    process.stderr.write("Example: npx mcp-wiretap -- npx -y @modelcontextprotocol/server-filesystem ~/Code\n\n");
    process.stderr.write("Run 'npx mcp-wiretap --help' for full usage.\n");
    process.exit(1);
  }

  // Start the proxy
  const proxy = new WiretapProxy({
    command: parsed.serverCommand,
    args: parsed.serverArgs,
    dbPath: parsed.flags.db,
    displayOptions: {
      verbose: parsed.flags.verbose,
      quiet: parsed.flags.quiet,
      noColor: parsed.flags.noColor,
      maxPayload: parsed.flags.maxPayload || null,
      filter: parsed.flags.filter || null,
    },
  });

  proxy.start(parsed.serverCommand, parsed.serverArgs);
}

main();
