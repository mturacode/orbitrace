#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { latestCodexSession, latestSession, projectDirFor } from "./ingest/discover.js";
import { startServer } from "./server.js";
import { SessionSource, GitSource, WaitingSource, type Source } from "./sources.js";

export interface CliOptions {
  file?: string;
  git?: number;
  cwd: string;
  port: number;
  open: boolean;
  live: boolean;
  command: string[];
  help: boolean;
  /** Restrict session discovery to one agent; undefined picks whichever logged most recently. */
  agent?: "claude" | "codex";
}

export function parseArgs(argv: string[], cwd = process.cwd()): CliOptions {
  const o: CliOptions = { cwd, port: 4317, open: true, live: true, command: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      o.command = argv.slice(i + 1);
      break;
    } else if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--git") {
      const next = argv[i + 1];
      if (next && /^\d+$/.test(next)) {
        o.git = Number(next);
        i++;
      } else o.git = 300;
    } else if (a === "--port" || a === "-p") o.port = Number(argv[++i]);
    else if (a === "--cwd") o.cwd = resolve(argv[++i] ?? ".");
    else if (a === "--no-open") o.open = false;
    else if (a === "--no-live") o.live = false;
    else if (a === "--codex" || a === "--claude") o.agent = a === "--codex" ? "codex" : "claude";
    else if (!a.startsWith("-")) o.file = resolve(a);
    else throw new Error(`unknown option ${a}`);
  }
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new Error("invalid --port");
  return o;
}

/** The session log to open for `cwd`: the newest of Claude Code's and Codex CLI's, unless `agent` names one. */
export function findSession(
  cwd: string,
  agent?: "claude" | "codex",
  dirs: { claudeProjectDir?: string; codexHome?: string } = {},
): string | undefined {
  const claude = agent === "codex" ? undefined : latestSession(dirs.claudeProjectDir ?? projectDirFor(cwd));
  const codex = agent === "claude" ? undefined : latestCodexSession(cwd, { home: dirs.codexHome });
  if (!claude || !codex) return claude ?? codex;
  return statSync(codex).mtimeMs > statSync(claude).mtimeMs ? codex : claude;
}

const HELP = `orbitrace: watch your coding agent orbit your codebase

  orbitrace                    latest Claude Code or Codex CLI session for this folder, live
  orbitrace <session.jsonl>    a specific session file (Claude Code or Codex rollout)
  orbitrace -- claude [args]   start an agent (claude, codex, …) and watch it from its first move
  orbitrace --git [N]          replay the last N commits (default 300)

  --cwd <dir>   project folder (default: current)
  --port <n>    port (default 4317, next free one if busy)
  --no-open     do not open the browser
  --no-live     do not follow the file for new events
  --claude, --codex   only look for that agent's sessions
`;

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP);
    return;
  }
  const webDir = join(dirname(fileURLToPath(import.meta.url)), "web");
  if (!existsSync(join(webDir, "index.html"))) throw new Error(`web bundle missing at ${webDir}; run the build first`);

  let source: Source;
  let child: ReturnType<typeof spawn> | undefined;
  if (opts.git !== undefined) {
    source = new GitSource(opts.cwd, opts.git);
  } else if (opts.command.length) {
    source = new WaitingSource(opts.cwd, Date.now(), (f) => log(`attached to ${f}`));
  } else {
    const file = opts.file ?? findSession(opts.cwd, opts.agent);
    if (!file) {
      log(`no ${opts.agent ?? "Claude Code or Codex"} session found for ${opts.cwd}; showing git history instead`);
      source = new GitSource(opts.cwd, 300);
    } else source = new SessionSource(file, opts.file ? undefined : opts.cwd, opts.live);
  }

  const srv = await startServer(source, webDir, opts.port);
  log(`${srv.url}`);
  if (opts.open) openBrowser(srv.url);

  if (opts.command.length) {
    child = spawn(opts.command[0]!, opts.command.slice(1), { stdio: "inherit", cwd: opts.cwd });
    child.on("exit", (code) => log(`agent exited (${code ?? "signal"}); viewer still at ${srv.url}, Ctrl+C to quit`));
  }

  const stop = async () => {
    source.close();
    await srv.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

function log(msg: string): void {
  process.stderr.write(`\x1b[38;5;45m◉ orbitrace\x1b[0m ${msg}\n`);
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

const isEntry = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntry) {
  main().catch((err) => {
    process.stderr.write(`orbitrace: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
