/** Synthetic Codex CLI rollout lines with the same shape as real ones (no real session data). */
import { at, CWD, HOME } from "./fixtures.js";

export { CWD, HOME };

function line(offset: number, type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: at(offset), type, payload });
}

export function sessionMeta(id: string, extra: Record<string, unknown> = {}): string {
  return line(0, "session_meta", { id, cwd: CWD, cli_version: "0.174.0", source: "exec", git: { branch: "main" }, base_instructions: { text: "…" }, ...extra });
}

export function fnCall(offset: number, callId: string, name: string, args: Record<string, unknown>): string {
  return line(offset, "response_item", { type: "function_call", name, arguments: JSON.stringify(args), call_id: callId });
}

export function fnOutput(offset: number, callId: string, output: unknown): string {
  return line(offset, "response_item", { type: "function_call_output", call_id: callId, output });
}

export function customCall(offset: number, callId: string, name: string, input: string): string {
  return line(offset, "response_item", { type: "custom_tool_call", status: "completed", name, input, call_id: callId });
}

export function customOutput(offset: number, callId: string, output: unknown): string {
  return line(offset, "response_item", { type: "custom_tool_call_output", call_id: callId, output });
}

export function tokenCount(offset: number, total: number, last = { input_tokens: 5000, cached_input_tokens: 4800, cache_write_input_tokens: 0, output_tokens: 40, reasoning_output_tokens: 10, total_tokens: 5040 }): string {
  return line(offset, "event_msg", { type: "token_count", info: { total_token_usage: { ...last, total_tokens: total }, last_token_usage: last, model_context_window: 400000 } });
}

const shellOut = (code: number, body: string) => `Chunk ID: 1a2b\nWall time: 0.1 seconds\nProcess exited with code ${code}\nOutput:\n${body}`;

/** Older Codex CLI: one function call per shell command, apply_patch as a custom tool. */
export const DIRECT_LINES: string[] = [
  sessionMeta("019d-main"),
  line(10, "turn_context", { cwd: CWD, model: "gpt-5.5-codex", effort: "high" }),
  line(20, "response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "fix the bug" }] }),
  fnCall(100, "c1", "exec_command", { cmd: "nl -ba src/app.ts | sed -n '1,80p'", workdir: CWD, yield_time_ms: 1000 }),
  fnOutput(300, "c1", shellOut(0, "x".repeat(400))),
  tokenCount(310, 5040),
  tokenCount(311, 5040),
  customCall(1000, "c2", "apply_patch", "*** Begin Patch\n*** Update File: src/app.ts\n@@\n-a\n+b\n*** Add File: src/new.ts\n+export {};\n*** End Patch"),
  customOutput(1100, "c2", "Success. Updated the following files:\nM src/app.ts\nA src/new.ts"),
  fnCall(2000, "c3", "exec_command", { cmd: "pnpm vitest run test/app.test.ts", workdir: CWD }),
  fnOutput(9000, "c3", shellOut(1, "FAIL test/app.test.ts")),
  fnCall(9100, "c4", "write_stdin", { session_id: 3, chars: "q" }),
  fnOutput(9200, "c4", "Chunk ID: 9\nOutput:\n"),
  fnCall(9300, "c5", "exec_command", { cmd: "rg -n TODO src", workdir: CWD }),
  fnOutput(9400, "c5", shellOut(0, "src/app.ts:3: TODO")),
  fnCall(9500, "c6", "update_plan", { plan: [{ step: "fix", status: "completed" }] }),
  fnOutput(9600, "c6", "Plan updated"),
  "{not json",
  tokenCount(9700, 10080),
];

/** Newer Codex CLI ("code mode"): the model writes a JS cell that calls tools.*; one output for the whole cell. */
export const CELL_LINES: string[] = [
  sessionMeta("019e-main"),
  line(10, "turn_context", { cwd: CWD, model: "gpt-5.6" }),
  customCall(
    100,
    "x1",
    "exec",
    [
      `const r = await tools.exec_command({cmd: "sed -n '1,40p' src/util.ts", workdir: "${CWD}", max_output_tokens: 4000});`,
      "text(r);",
      'await tools.apply_patch("*** Begin Patch\\n*** Update File: src/util.ts\\n@@\\n-a\\n+b\\n*** End Patch\\n");',
      `await tools.view_image({path: "${CWD}/docs/shot.png"});`,
      "await tools.web__run({q: 'vitest docs'});",
    ].join("\n"),
  ),
  customOutput(800, "x1", [{ type: "input_text", text: `exit_code: 0\n${"y".repeat(800)}` }]),
  customCall(1000, "x2", "exec", `text(await tools.exec_command({cmd: \`cd ${CWD}/test && npm test -- app.test.ts\`}));`),
  customOutput(5000, "x2", [{ type: "input_text", text: "exit_code: 1\nFAIL app.test.ts" }]),
  tokenCount(5100, 6000, { input_tokens: 7000, cached_input_tokens: 6000, cache_write_input_tokens: 500, output_tokens: 100, reasoning_output_tokens: 0, total_tokens: 7100 }),
];
