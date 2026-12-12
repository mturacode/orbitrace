import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

export function claudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
}

/** Claude Code stores sessions under projects/<cwd with every non-alphanumeric char replaced by "-">. */
export function projectDirFor(cwd: string, home = claudeHome()): string {
  return join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
}

export function latestSession(projectDir: string, newerThanMs = 0): string | undefined {
  if (!existsSync(projectDir)) return undefined;
  let best: string | undefined;
  let bestTime = newerThanMs;
  for (const name of readdirSync(projectDir)) {
    if (!name.endsWith(".jsonl")) continue;
    const file = join(projectDir, name);
    const m = statSync(file).mtimeMs;
    if (m > bestTime) {
      best = file;
      bestTime = m;
    }
  }
  return best;
}

export function subagentFiles(sessionFile: string): string[] {
  const dir = join(dirname(sessionFile), basename(sessionFile, ".jsonl"), "subagents");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".jsonl"))
    .sort()
    .map((n) => join(dir, n));
}

export function codexHome(): string {
  return process.env.CODEX_HOME ?? join(homedir(), ".codex");
}

/** Reads up to the first newline (session_meta lines carry the full system prompt, ~30 KB). */
export function readFirstLine(file: string, max = 4 * 1024 * 1024): string | undefined {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return undefined;
  }
  try {
    const chunks: Buffer[] = [];
    let pos = 0;
    while (pos < max) {
      const buf = Buffer.alloc(64 * 1024);
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      const nl = buf.subarray(0, n).indexOf(10);
      if (nl >= 0) {
        chunks.push(buf.subarray(0, nl));
        return Buffer.concat(chunks).toString("utf8");
      }
      chunks.push(buf.subarray(0, n));
      pos += n;
    }
    return chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
  } finally {
    closeSync(fd);
  }
}

export type SessionFormat = "claude" | "codex";

export function detectFormat(file: string): SessionFormat {
  try {
    const d = JSON.parse(readFirstLine(file) ?? "");
    return d?.type === "session_meta" || (d?.payload && typeof d.payload === "object" && "timestamp" in d) ? "codex" : "claude";
  } catch {
    return "claude";
  }
}

export interface CodexHead {
  file: string;
  id?: string;
  cwd?: string;
  parentId?: string;
  nickname?: string;
}

const headCache = new Map<string, CodexHead>();

/** The session_meta of a rollout file; immutable once written, so cached per path. */
export function codexHead(file: string): CodexHead {
  const hit = headCache.get(file);
  if (hit) return hit;
  const head: CodexHead = { file };
  try {
    const d = JSON.parse(readFirstLine(file) ?? "");
    const p = d?.type === "session_meta" ? d.payload : undefined;
    if (p) {
      if (typeof p.id === "string") head.id = p.id;
      if (typeof p.cwd === "string") head.cwd = p.cwd.replace(/\/+$/, "");
      if (typeof p.parent_thread_id === "string" && p.parent_thread_id) head.parentId = p.parent_thread_id;
      if (typeof p.agent_nickname === "string" && p.agent_nickname) head.nickname = p.agent_nickname;
      headCache.set(file, head);
    }
  } catch {
    // a rollout whose first line is still being written: try again next time
  }
  return head;
}

/** Day folders under sessions/YYYY/MM/DD, oldest first. */
export function codexDayDirs(home = codexHome()): string[] {
  const root = join(home, "sessions");
  const out: string[] = [];
  const kids = (dir: string) => {
    try {
      return readdirSync(dir).filter((n) => /^\d+$/.test(n)).sort();
    } catch {
      return [];
    }
  };
  for (const y of kids(root)) for (const m of kids(join(root, y))) for (const d of kids(join(root, y, m))) out.push(join(root, y, m, d));
  return out;
}

function rollouts(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.startsWith("rollout-") && n.endsWith(".jsonl"))
      .sort()
      .map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/**
 * Newest top-level Codex rollout whose cwd is `cwd`. Subagent rollouts (they carry parent_thread_id) are skipped:
 * they are attached to their parent by codexSubagentFiles. `days` bounds the scan to the newest day folders.
 */
export function latestCodexSession(cwd: string, opts: { home?: string; newerThanMs?: number; days?: number } = {}): string | undefined {
  const want = cwd.replace(/\/+$/, "");
  let dirs = codexDayDirs(opts.home);
  if (opts.days) dirs = dirs.slice(-opts.days);
  let best: string | undefined;
  let bestTime = opts.newerThanMs ?? 0;
  for (const dir of dirs) {
    for (const file of rollouts(dir)) {
      let m: number;
      try {
        m = statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (m <= bestTime) continue;
      const head = codexHead(file);
      if (head.cwd !== want || head.parentId) continue;
      best = file;
      bestTime = m;
    }
  }
  return best;
}

/** Subagent rollouts descending from `mainId`, searched from the parent's day folder up to two days later. */
export function codexSubagentFiles(mainFile: string, mainId: string, home = codexHome()): CodexHead[] {
  const dirs = codexDayDirs(home);
  const start = dirs.indexOf(dirname(mainFile));
  const scan = start >= 0 ? dirs.slice(start, start + 3) : [dirname(mainFile)];
  const heads = scan.flatMap(rollouts).map(codexHead);
  const family = new Set([mainId]);
  const out: CodexHead[] = [];
  // files sort by start time, so a parent precedes its children
  for (const h of heads) {
    if (h.file === mainFile || !h.parentId || !h.id || !family.has(h.parentId)) continue;
    family.add(h.id);
    out.push(h);
  }
  return out;
}

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", "target", ".venv", "__pycache__", ".turbo", "coverage"]);

/** Repo file list: `git ls-files` when possible, otherwise a bounded directory walk. */
export function listRepoFiles(cwd: string, cap = 20000): string[] {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\0").filter(Boolean).slice(0, cap);
  } catch {
    const files: string[] = [];
    const walk = (dir: string) => {
      if (files.length >= cap) return;
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        if (files.length >= cap) return;
        if (SKIP.has(name) || name.startsWith(".")) continue;
        const full = join(dir, name);
        let s;
        try {
          s = statSync(full);
        } catch {
          continue;
        }
        if (s.isDirectory()) walk(full);
        else files.push(relative(cwd, full).split("\\").join("/"));
      }
    };
    walk(cwd);
    return files;
  }
}
