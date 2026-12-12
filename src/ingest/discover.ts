import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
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
