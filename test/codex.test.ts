import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OUTSIDE } from "../src/core/types.js";
import { CodexSessionParser, shellKind } from "../src/ingest/codex.js";
import { codexSubagentFiles, detectFormat, latestCodexSession } from "../src/ingest/discover.js";
import { CELL_LINES, CWD, DIRECT_LINES, HOME, customCall, sessionMeta } from "./codex-fixtures.js";
import { REPO_FILES, SESSION_LINES } from "./fixtures.js";

function knownSet(files: string[]): Set<string> {
  const s = new Set<string>();
  for (const f of files) {
    const p = f.split("/");
    for (let i = 1; i <= p.length; i++) s.add(p.slice(0, i).join("/"));
  }
  return s;
}

function parse(lines: string[]) {
  const known = knownSet(REPO_FILES);
  const parser = new CodexSessionParser("main", { cwd: CWD, home: HOME, isKnown: (r) => known.has(r) });
  const events = lines.flatMap((l) => parser.pushLine(l));
  return { parser, events };
}

const touches = (events: ReturnType<typeof parse>["events"]) =>
  events.filter((e) => e.kind !== "result" && e.kind !== "error" && e.kind !== "think").map((e) => [e.kind, e.path]);
const results = (events: ReturnType<typeof parse>["events"]) =>
  events.filter((e) => e.kind === "result" || e.kind === "error").map((e) => [e.kind, e.path]);

describe("CodexSessionParser, direct tool calls", () => {
  it("classifies shell commands by what they do and patches by the files they touch", () => {
    expect(touches(parse(DIRECT_LINES).events)).toEqual([
      ["read", "src/app.ts"],
      ["edit", "src/app.ts"],
      ["write", "src/new.ts"],
      ["bash", "test/app.test.ts"],
      ["search", "src"],
      ["tool", ""],
    ]);
  });

  it("marks non-zero exits as errors, ignores write_stdin, and estimates tokens from output length", () => {
    const { events } = parse(DIRECT_LINES);
    expect(results(events)).toEqual([
      ["result", "src/app.ts"],
      ["result", "src/app.ts"],
      ["result", "src/new.ts"],
      ["error", "test/app.test.ts"],
      ["result", "src"],
      ["result", ""],
    ]);
    const first = events.find((e) => e.kind === "result")!;
    expect(first.tokens).toBe(Math.ceil((73 + 400) / 4));
  });

  it("counts usage once per token_count total, treating cached input as part of input", () => {
    const usage = parse(DIRECT_LINES).events.filter((e) => e.usage);
    expect(usage.map((e) => [e.kind, e.usage, e.label])).toEqual([
      ["think", { fresh: 240, context: 5000 }, "gpt-5.5-codex"],
      ["think", { fresh: 240, context: 5000 }, "gpt-5.5-codex"],
    ]);
  });

  it("labels patched files with the repo-relative path, never the absolute one", () => {
    const patch = `*** Begin Patch\n*** Add File: ${CWD}/src/abs.ts\n+export {};\n*** End Patch`;
    const events = parse([sessionMeta("s1"), customCall(500, "p9", "apply_patch", patch)]).events;
    expect(events.filter((e) => e.path).map((e) => [e.path, e.label])).toEqual([["src/abs.ts", "apply_patch: src/abs.ts"]]);
  });

  it("keeps session metadata", () => {
    const { parser, events } = parse(DIRECT_LINES);
    expect(parser.meta).toMatchObject({ cwd: CWD, gitBranch: "main", model: "gpt-5.5-codex", sessionId: "019d-main" });
    expect(events.every((e) => Number.isFinite(e.t) && e.agent === "main")).toBe(true);
  });

  it("learns cwd from session_meta when none is given", () => {
    const parser = new CodexSessionParser("sub:1", { home: HOME });
    const events = DIRECT_LINES.flatMap((l) => parser.pushLine(l));
    expect(events.find((e) => e.kind === "edit")?.path).toBe("src/app.ts");
  });

  it("emits nothing for a Claude Code session", () => {
    expect(parse(SESSION_LINES).events).toEqual([]);
  });
});

describe("CodexSessionParser, code-mode exec cells", () => {
  it("finds every tools.* call inside one cell", () => {
    expect(touches(parse(CELL_LINES).events)).toEqual([
      ["read", "src/util.ts"],
      ["edit", "src/util.ts"],
      ["read", "docs/shot.png"],
      ["tool", ""],
      ["bash", "test/app.test.ts"],
    ]);
  });

  it("splits the cell's output over the files it touched and reads exit_code", () => {
    const { events } = parse(CELL_LINES);
    expect(results(events)).toEqual([
      ["result", "src/util.ts"],
      ["result", "docs/shot.png"],
      ["result", ""],
      ["error", "test/app.test.ts"],
    ]);
    expect(events.filter((e) => e.usage).map((e) => e.usage)).toEqual([{ fresh: 1100, context: 7000 }]);
  });
});

describe("shellKind", () => {
  it.each([
    ["cat README.md", "read"],
    ["cd src && nl -ba app.ts | head -40", "read"],
    ["sed -i 's/a/b/' src/app.ts", "edit"],
    ["rtk rg -n foo", "search"],
    ["FOO=1 find . -name '*.ts'", "search"],
    ["git status", "bash"],
    ["pnpm test", "bash"],
  ])("%s → %s", (cmd, kind) => {
    expect(shellKind(cmd)).toBe(kind);
  });
});

describe("Codex session discovery", () => {
  function home(): string {
    const root = mkdtempSync(join(tmpdir(), "orbitrace-codex-"));
    const put = (day: string, name: string, first: string, mtime: number) => {
      const dir = join(root, "sessions", day);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, name);
      writeFileSync(file, `${first}\n`);
      utimesSync(file, mtime, mtime);
      return file;
    };
    put("2026/12/10", "rollout-2026-12-10T09-00-00-a.jsonl", sessionMeta("a"), 1000);
    put("2026/12/11", "rollout-2026-12-11T09-00-00-b.jsonl", sessionMeta("b"), 2000);
    put("2026/12/11", "rollout-2026-12-11T09-05-00-c.jsonl", sessionMeta("c", { parent_thread_id: "b", agent_nickname: "Ada", source: { subagent: {} } }), 3000);
    put("2026/12/12", "rollout-2026-12-12T00-10-00-d.jsonl", sessionMeta("d", { parent_thread_id: "c", agent_nickname: "Grace", source: { subagent: {} } }), 4000);
    put("2026/12/12", "rollout-2026-12-12T08-00-00-e.jsonl", sessionMeta("e", { cwd: "/elsewhere" }), 5000);
    return root;
  }

  it("picks the newest main session for the folder, skipping subagents and other folders", () => {
    const h = home();
    expect(latestCodexSession(CWD, { home: h })).toMatch(/-b\.jsonl$/);
    expect(latestCodexSession(CWD, { home: h, newerThanMs: 2_500_000 })).toBeUndefined();
    expect(latestCodexSession("/nowhere", { home: h })).toBeUndefined();
  });

  it("follows parent_thread_id to subagents and their own subagents, across midnight", () => {
    const h = home();
    const main = latestCodexSession(CWD, { home: h })!;
    expect(codexSubagentFiles(main, "b", h).map((s) => s.nickname)).toEqual(["Ada", "Grace"]);
  });

  it("tells Codex rollouts from Claude sessions by their first record", () => {
    const dir = mkdtempSync(join(tmpdir(), "orbitrace-fmt-"));
    writeFileSync(join(dir, "codex.jsonl"), `${DIRECT_LINES.join("\n")}\n`);
    writeFileSync(join(dir, "claude.jsonl"), `${SESSION_LINES.join("\n")}\n`);
    expect(detectFormat(join(dir, "codex.jsonl"))).toBe("codex");
    expect(detectFormat(join(dir, "claude.jsonl"))).toBe("claude");
  });
});

it("keeps paths outside the repo in the outside bucket", () => {
  const parser = new CodexSessionParser("main", { cwd: CWD, home: HOME });
  const events = [sessionMeta("z"), JSON.stringify({ timestamp: "2026-12-12T10:00:01.000Z", type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "cat ~/.codex/AGENTS.md" }), call_id: "o1" } })].flatMap((l) => parser.pushLine(l));
  expect(events.map((e) => [e.kind, e.path])).toEqual([["read", `${OUTSIDE}/.codex/AGENTS.md`]]);
});
