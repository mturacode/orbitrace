import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli.js";
import type { Snapshot } from "../src/core/types.js";
import { latestSession, listRepoFiles, projectDirFor, subagentFiles } from "../src/ingest/discover.js";
import { startServer } from "../src/server.js";
import { ClaudeSource, JsonlTail } from "../src/sources.js";
import { assistant, SESSION_LINES, toolResult, toolUse, user } from "./fixtures.js";

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "orbitrace-rt-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("discover", () => {
  it("maps a cwd to Claude Code's project folder name", () => {
    expect(projectDirFor("/Users/a.b/My Proj_x", "/h/.claude")).toBe("/h/.claude/projects/-Users-a-b-My-Proj-x");
  });

  it("picks the newest session newer than a cutoff and lists its subagents", () => {
    const dir = join(root, "proj");
    mkdirSync(join(dir, "s2", "subagents"), { recursive: true });
    writeFileSync(join(dir, "s1.jsonl"), "");
    writeFileSync(join(dir, "s2.jsonl"), "");
    writeFileSync(join(dir, "s2", "subagents", "agent-b.jsonl"), "");
    writeFileSync(join(dir, "s2", "subagents", "agent-a.jsonl"), "");
    writeFileSync(join(dir, "notes.txt"), "");
    utimesSync(join(dir, "s1.jsonl"), 1000, 1000);
    utimesSync(join(dir, "s2.jsonl"), 2000, 2000);
    expect(latestSession(dir)).toBe(join(dir, "s2.jsonl"));
    expect(latestSession(dir, 3_000_000)).toBeUndefined();
    expect(latestSession(join(root, "missing"))).toBeUndefined();
    expect(subagentFiles(join(dir, "s2.jsonl")).map((f) => f.split("/").pop())).toEqual(["agent-a.jsonl", "agent-b.jsonl"]);
    expect(subagentFiles(join(dir, "s1.jsonl"))).toEqual([]);
  });

  it("lists files without git, skipping heavy folders", () => {
    const repo = join(root, "plain");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "node_modules", "x"), { recursive: true });
    writeFileSync(join(repo, "src", "a.ts"), "");
    writeFileSync(join(repo, "node_modules", "x", "i.js"), "");
    writeFileSync(join(repo, "README.md"), "");
    expect(listRepoFiles(repo).sort()).toEqual(["README.md", "src/a.ts"]);
    expect(listRepoFiles(repo, 1)).toHaveLength(1);
  });
});

describe("JsonlTail", () => {
  it("returns only complete new lines and survives truncation", () => {
    const f = join(root, "tail.jsonl");
    writeFileSync(f, "a\nb\npart");
    const t = new JsonlTail(f);
    expect(t.readNew()).toEqual(["a", "b"]);
    expect(t.readNew()).toEqual([]);
    appendFileSync(f, "ial\nc\n");
    expect(t.readNew()).toEqual(["partial", "c"]);
    writeFileSync(f, "z\n");
    expect(t.readNew()).toEqual(["z"]);
  });
});

describe("ClaudeSource + server", () => {
  it("serves a snapshot, streams appended events over SSE, and picks up subagents", async () => {
    const repo = join(root, "demo");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "test"), { recursive: true });
    for (const f of ["src/app.ts", "test/app.test.ts", "README.md"]) writeFileSync(join(repo, f), "");
    const sessDir = join(root, "sessions");
    mkdirSync(sessDir, { recursive: true });
    const session = join(sessDir, "abcd.jsonl");
    writeFileSync(session, SESSION_LINES.map((l) => l.replaceAll("/work/demo", repo)).join("\n") + "\n");

    const web = join(root, "web");
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, "index.html"), "<!doctype html><title>t</title>");

    const source = new ClaudeSource(session, repo, true);
    const srv = await startServer(source, web, 0);
    try {
      const snap = (await (await fetch(`${srv.url}/api/snapshot`)).json()) as Snapshot;
      expect(snap.mode).toBe("claude");
      expect(snap.title).toBe("demo");
      expect(snap.files.sort()).toEqual(["README.md", "src/app.ts", "test/app.test.ts"]);
      expect(snap.events.find((e) => e.kind === "read")?.path).toBe("src/app.ts");
      expect(snap.subtitle).toContain("claude-opus-5-5");

      expect((await fetch(`${srv.url}/`)).status).toBe(200);
      expect((await fetch(`${srv.url}/../../etc/passwd`)).status).toBe(404);
      expect((await fetch(`${srv.url}/%2e%2e/%2e%2e/etc/passwd`)).status).toBe(404);

      const ctrl = new AbortController();
      const res = await fetch(`${srv.url}/api/stream`, { signal: ctrl.signal });
      const reader = res.body!.getReader();
      const received: string[] = [];
      const pump = (async () => {
        const dec = new TextDecoder();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            received.push(dec.decode(value));
          }
        } catch {
          /* aborted */
        }
      })();

      await sleep(100);
      appendFileSync(session, assistant(70000, "m9", [toolUse("t9", "Write", { file_path: `${repo}/src/new.ts`, content: "x" })]).replaceAll("/work/demo", repo) + "\n");
      const subDir = join(sessDir, "abcd", "subagents");
      mkdirSync(subDir, { recursive: true });
      writeFileSync(join(subDir, "agent-1.jsonl"), user(71000, [toolResult("zz", "orphan")]).replaceAll("/work/demo", repo) + "\n");

      for (let i = 0; i < 40 && !received.join("").includes("src/new.ts"); i++) await sleep(50);
      const text = received.join("");
      expect(text).toContain('"kind":"write"');
      expect(text).toContain("src/new.ts");

      for (let i = 0; i < 40 && !received.join("").includes("subagent 1"); i++) await sleep(50);
      expect(received.join("")).toContain("subagent 1");
      expect(received.join("")).toMatch(/"total":\d+/);

      ctrl.abort();
      await pump;
    } finally {
      source.close();
      await srv.close();
    }
  });
});

describe("parseArgs", () => {
  it("parses modes, flags and the wrapped command", () => {
    expect(parseArgs([], "/w")).toMatchObject({ cwd: "/w", port: 4317, open: true, live: true, command: [] });
    expect(parseArgs(["--git"], "/w").git).toBe(300);
    expect(parseArgs(["--git", "50", "--no-open", "--port", "9000"], "/w")).toMatchObject({ git: 50, open: false, port: 9000 });
    expect(parseArgs(["--", "claude", "--resume", "x"], "/w").command).toEqual(["claude", "--resume", "x"]);
    expect(parseArgs(["s.jsonl"], "/w").file).toMatch(/s\.jsonl$/);
    expect(() => parseArgs(["--bogus"], "/w")).toThrow(/unknown option/);
    expect(() => parseArgs(["--port", "x"], "/w")).toThrow(/port/);
  });
});
