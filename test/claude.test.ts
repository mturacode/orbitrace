import { describe, expect, it } from "vitest";
import { OUTSIDE } from "../src/core/types.js";
import { ClaudeSessionParser, kindOf } from "../src/ingest/claude.js";
import { CWD, HOME, REPO_FILES, SESSION_LINES } from "./fixtures.js";

function knownSet(files: string[]): Set<string> {
  const s = new Set<string>();
  for (const f of files) {
    const p = f.split("/");
    for (let i = 1; i <= p.length; i++) s.add(p.slice(0, i).join("/"));
  }
  return s;
}

function parse() {
  const known = knownSet(REPO_FILES);
  const parser = new ClaudeSessionParser("main", { cwd: CWD, home: HOME, isKnown: (r) => known.has(r) });
  const events = SESSION_LINES.flatMap((l) => parser.pushLine(l));
  return { parser, events };
}

describe("ClaudeSessionParser", () => {
  it("counts usage once per assistant message even when the message spans several lines", () => {
    const { events } = parse();
    const usage = events.filter((e) => e.usage);
    expect(usage.map((e) => e.usage)).toEqual([
      { fresh: 250, context: 5210 },
      { fresh: 250, context: 5210 },
      { fresh: 250, context: 5210 },
      { fresh: 250, context: 5210 },
    ]);
  });

  it("turns file tools into repo-relative file events", () => {
    const { events } = parse();
    const calls = events.filter((e) => ["read", "edit", "write", "search", "bash"].includes(e.kind));
    expect(calls.map((e) => [e.kind, e.path])).toEqual([
      ["read", "src/app.ts"],
      ["edit", "src/app.ts"],
      ["bash", "test/app.test.ts"],
      ["search", "."],
      ["read", `${OUTSIDE}/.claude/CLAUDE.md`],
    ]);
  });

  it("labels file events with what they say, not the bare tool name", () => {
    const { events } = parse();
    const calls = events.filter((e) => ["read", "edit", "bash", "search"].includes(e.kind));
    // Read/Edit carry no extra text: no label, so the ticker shows the path; Bash and Grep keep theirs
    expect(calls.map((e) => e.label)).toEqual([undefined, undefined, "Bash: Run app tests", "Grep: TODO", undefined]);
  });

  it("estimates injected tokens from tool output length and marks errors", () => {
    const { events } = parse();
    const results = events.filter((e) => e.kind === "result" || e.kind === "error");
    expect(results.map((e) => [e.kind, e.path, e.tokens])).toEqual([
      ["result", "src/app.ts", 1000],
      ["result", "src/app.ts", 1],
      ["error", "test/app.test.ts", 6],
      ["result", ".", 5],
    ]);
  });

  it("keeps session metadata and skips malformed or non-message lines", () => {
    const { parser, events } = parse();
    expect(parser.meta).toMatchObject({ cwd: CWD, gitBranch: "main", model: "claude-opus-5-5", sessionId: "abcd1234-0000" });
    expect(events.every((e) => Number.isFinite(e.t) && e.agent === "main")).toBe(true);
  });

  it("learns cwd from the session when none is given", () => {
    const parser = new ClaudeSessionParser("sub:1", { home: HOME });
    const events = SESSION_LINES.flatMap((l) => parser.pushLine(l));
    expect(events.find((e) => e.kind === "read")?.path).toBe("src/app.ts");
    expect(events.every((e) => e.agent === "sub:1")).toBe(true);
  });

  it("maps tool names to kinds, including MCP tools", () => {
    expect(kindOf("Read")).toBe("read");
    expect(kindOf("MultiEdit")).toBe("edit");
    expect(kindOf("Glob")).toBe("search");
    expect(kindOf("mcp__plugin_context-mode_context-mode__ctx_execute")).toBe("bash");
    expect(kindOf("WebFetch")).toBe("tool");
  });
});
