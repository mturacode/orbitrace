/** Synthetic Claude Code session lines with the same shape as real ones (no real session data). */
export const CWD = "/work/demo";
export const HOME = "/home/dev";

let clock = Date.parse("2026-12-12T10:00:00.000Z");
export function at(offsetMs: number): string {
  return new Date(clock + offsetMs).toISOString();
}

export function assistant(offset: number, id: string, blocks: unknown[], usage = { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 5000, output_tokens: 40 }): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: at(offset),
    cwd: CWD,
    gitBranch: "main",
    sessionId: "abcd1234-0000",
    message: { id, model: "claude-opus-5-5", role: "assistant", content: blocks, usage },
  });
}

export function toolUse(id: string, name: string, input: Record<string, unknown>) {
  return { type: "tool_use", id, name, input };
}

export function user(offset: number, results: unknown[]): string {
  return JSON.stringify({ type: "user", timestamp: at(offset), cwd: CWD, message: { role: "user", content: results } });
}

export function toolResult(id: string, content: unknown, isError = false) {
  return { type: "tool_result", tool_use_id: id, content, is_error: isError };
}

export const SESSION_LINES: string[] = [
  JSON.stringify({ type: "permission-mode", permissionMode: "default", sessionId: "abcd1234-0000" }),
  assistant(0, "m1", [{ type: "thinking", thinking: "…" }]),
  assistant(0, "m1", [toolUse("t1", "Read", { file_path: `${CWD}/src/app.ts` })]),
  user(500, [toolResult("t1", "x".repeat(4000))]),
  assistant(1200, "m2", [toolUse("t2", "Edit", { file_path: `${CWD}/src/app.ts`, old_string: "a", new_string: "b" })]),
  assistant(1200, "m2", [toolUse("t3", "Bash", { command: `cd ${CWD} && npm test -- test/app.test.ts`, description: "Run app tests" })]),
  user(1700, [toolResult("t2", "ok")]),
  user(9000, [toolResult("t3", [{ type: "text", text: "FAIL test/app.test.ts" }], true)]),
  "{not json",
  assistant(60000, "m3", [toolUse("t4", "Grep", { pattern: "TODO" })]),
  user(60300, [toolResult("t4", "src/app.ts:3: TODO")]),
  assistant(61000, "m4", [toolUse("t5", "Read", { file_path: `${HOME}/.claude/CLAUDE.md` })]),
];

export const REPO_FILES = ["src/app.ts", "src/util.ts", "test/app.test.ts", "README.md", "package.json"];
