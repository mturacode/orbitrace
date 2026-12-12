import type { EventKind, OrbitEvent } from "../core/types.js";
import type { SessionMeta, SessionParser } from "./claude.js";
import { bashPaths, normalizePath, type PathContext } from "./paths.js";

export interface CodexMeta extends SessionMeta {
  parentId?: string;
  nickname?: string;
}

interface Touch {
  kind: EventKind;
  path: string;
  label: string;
}

interface Pending {
  paths: string[];
  tool: string;
}

const MAX_TOUCHES_PER_CALL = 12;

/**
 * Streaming parser for Codex CLI rollout JSONL (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`).
 *
 * Two generations of the format are handled:
 * - direct calls: `function_call` exec_command / shell / update_plan, `custom_tool_call` apply_patch;
 * - code mode: a `custom_tool_call` named `exec` whose input is a JS cell calling `tools.exec_command(...)`,
 *   `tools.apply_patch(...)`, `tools.view_image(...)`. One output covers the whole cell.
 *
 * Codex runs nearly everything through the shell, so the event kind comes from the command itself
 * (`cat`/`sed -n` read, `rg`/`find` search, `sed -i` edit). Usage comes from `token_count` events,
 * whose `input_tokens` already include cached input.
 */
export class CodexSessionParser implements SessionParser {
  readonly meta: CodexMeta = {};
  private readonly pending = new Map<string, Pending>();
  private lastTotal = -1;

  constructor(
    private readonly agent: string,
    private readonly ctx: Omit<PathContext, "cwd"> & { cwd?: string },
  ) {}

  pushText(text: string): OrbitEvent[] {
    const out: OrbitEvent[] = [];
    for (const line of text.split("\n")) if (line.trim()) out.push(...this.pushLine(line));
    return out;
  }

  pushLine(line: string): OrbitEvent[] {
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      return [];
    }
    const p = d?.payload;
    if (!p || typeof p !== "object") return [];
    if (d.type === "session_meta") {
      this.readMeta(p);
      return [];
    }
    if (d.type === "turn_context") {
      if (typeof p.model === "string" && p.model) this.meta.model = p.model;
      if (typeof p.cwd === "string" && !this.meta.cwd) this.meta.cwd = p.cwd;
      return [];
    }
    const cwd = this.ctx.cwd ?? this.meta.cwd;
    if (!cwd) return [];
    const t = Date.parse(d.timestamp);
    if (!Number.isFinite(t)) return [];
    const ctx: PathContext = { ...this.ctx, cwd };

    if (d.type === "event_msg") return p.type === "token_count" ? this.usage(t, p.info) : [];
    if (d.type !== "response_item") return [];
    switch (p.type) {
      case "function_call":
        return this.call(t, p.call_id, String(p.name ?? "tool"), functionTouches(String(p.name ?? ""), p.arguments, ctx));
      case "custom_tool_call": {
        const name = String(p.name ?? "tool");
        return this.call(t, p.call_id, name, customTouches(name, typeof p.input === "string" ? p.input : "", ctx));
      }
      case "local_shell_call": {
        const cmd = commandString(p.action?.command);
        const workdir = typeof p.action?.working_directory === "string" ? p.action.working_directory : undefined;
        return this.call(t, p.call_id, "shell", cmd ? shellTouches(cmd, workdir, ctx) : null);
      }
      case "function_call_output":
      case "custom_tool_call_output":
        return this.result(t, p.call_id, p.output);
    }
    return [];
  }

  private readMeta(p: any): void {
    if (typeof p.cwd === "string" && !this.meta.cwd) this.meta.cwd = p.cwd;
    if (typeof p.id === "string" && !this.meta.sessionId) this.meta.sessionId = p.id;
    if (typeof p.git?.branch === "string" && p.git.branch) this.meta.gitBranch = p.git.branch;
    if (typeof p.parent_thread_id === "string" && p.parent_thread_id) this.meta.parentId = p.parent_thread_id;
    if (typeof p.agent_nickname === "string" && p.agent_nickname) this.meta.nickname = p.agent_nickname;
  }

  /** `touches === null` means the call is plumbing (write_stdin, polling) and is dropped with its output. */
  private call(t: number, callId: unknown, tool: string, touches: Touch[] | null): OrbitEvent[] {
    if (!touches) return [];
    const list = touches.length ? touches.slice(0, MAX_TOUCHES_PER_CALL) : [{ kind: "tool" as EventKind, path: "", label: tool }];
    const paths: string[] = [];
    for (const tc of list) if (!paths.includes(tc.path)) paths.push(tc.path);
    if (typeof callId === "string") this.pending.set(callId, { paths, tool });
    return list.map((tc) => ({ t, agent: this.agent, kind: tc.kind, path: tc.path, tokens: 0, tool, label: tc.label }));
  }

  private result(t: number, callId: unknown, output: unknown): OrbitEvent[] {
    if (typeof callId !== "string") return [];
    const p = this.pending.get(callId);
    if (!p) return [];
    this.pending.delete(callId);
    const text = outputText(output);
    const tokens = Math.ceil(text.length / 4);
    const kind: EventKind = exitFailed(text) ? "error" : "result";
    const share = Math.round(tokens / p.paths.length);
    return p.paths.map((path) => ({ t, agent: this.agent, kind, path, tokens: share, tool: p.tool }));
  }

  private usage(t: number, info: any): OrbitEvent[] {
    const last = info?.last_token_usage;
    if (!last) return [];
    const total = num(info.total_token_usage?.total_tokens);
    // Codex repeats token_count (e.g. after a rate-limit update) without a new model call.
    if (total && total === this.lastTotal) return [];
    this.lastTotal = total;
    const input = num(last.input_tokens);
    const cached = num(last.cached_input_tokens);
    const output = num(last.output_tokens);
    return [
      {
        t,
        agent: this.agent,
        kind: "think",
        path: "",
        tokens: 0,
        label: this.meta.model,
        usage: { fresh: Math.max(0, input - cached) + output, context: input },
      },
    ];
  }
}

function functionTouches(name: string, rawArgs: unknown, ctx: PathContext): Touch[] | null {
  let args: any = {};
  if (typeof rawArgs === "string") {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      args = {};
    }
  } else if (rawArgs && typeof rawArgs === "object") args = rawArgs;
  if (name === "write_stdin") return null;
  if (name === "exec_command" || name === "shell" || name === "container.exec") {
    const cmd = commandString(args.cmd ?? args.command);
    const workdir = typeof args.workdir === "string" ? args.workdir : undefined;
    return cmd ? shellTouches(cmd, workdir, ctx) : [];
  }
  if (name === "view_image" && typeof args.path === "string") return [fileTouch("read", args.path, ctx, name)];
  return [{ kind: "tool", path: "", label: name }];
}

function customTouches(name: string, input: string, ctx: PathContext): Touch[] {
  if (name === "apply_patch") return patchTouches(input, ctx);
  if (name === "exec") return cellTouches(input, ctx);
  return [{ kind: "tool", path: "", label: name }];
}

/** Each `tools.<name>(` in a code-mode cell, with the source up to the next call as its argument text. */
function cellTouches(src: string, ctx: PathContext): Touch[] {
  const calls = [...src.matchAll(/\btools\.([A-Za-z_][\w]*)\s*\(/g)];
  const out: Touch[] = [];
  calls.forEach((m, i) => {
    const name = m[1]!;
    const args = src.slice(m.index! + m[0].length, calls[i + 1]?.index ?? src.length);
    if (name === "write_stdin") return;
    if (name === "exec_command") {
      const cmd = stringArg(args, "cmd");
      out.push(...(cmd ? shellTouches(cmd, stringArg(args, "workdir"), ctx) : [{ kind: "bash" as EventKind, path: "", label: "shell" }]));
    } else if (name === "apply_patch") out.push(...patchTouches(args, ctx));
    else if (name === "view_image") {
      const path = stringArg(args, "path");
      out.push(path ? fileTouch("read", path, ctx, name) : { kind: "read", path: "", label: name });
    } else out.push({ kind: "tool", path: "", label: name.replace(/__/g, ".") });
  });
  return out;
}

const PATCH_HEADER = /\*\*\* (Update File|Add File|Delete File|Move to): ([^\n\\"'`]+)/g;

function patchTouches(text: string, ctx: PathContext): Touch[] {
  const out: Touch[] = [];
  for (const m of text.matchAll(PATCH_HEADER)) {
    const kind: EventKind = m[1] === "Add File" || m[1] === "Move to" ? "write" : "edit";
    const touch = fileTouch(kind, m[2]!.trim(), ctx, "apply_patch");
    if (!out.some((o) => o.path === touch.path && o.kind === touch.kind)) out.push(touch);
  }
  return out;
}

function shellTouches(cmd: string, workdir: string | undefined, ctx: PathContext): Touch[] {
  const kind = shellKind(cmd);
  const label = `shell: ${clip(cmd)}`;
  const base = workdir ? normalizeAbs(workdir, ctx) : ctx.cwd;
  const paths = bashPaths(cmd, ctx, 6, base);
  return paths.length ? paths.map((path) => ({ kind, path, label })) : [{ kind, path: "", label }];
}

function fileTouch(kind: EventKind, raw: string, ctx: PathContext, label: string): Touch {
  const path = normalizePath(raw, ctx);
  // the repo-relative path, never the absolute one: a recording must not spell out the user's home folder
  return { kind, path, label: `${label}: ${clip(path)}` };
}

function normalizeAbs(dir: string, ctx: PathContext): string {
  if (dir === "~" || dir.startsWith("~/")) return ctx.home + dir.slice(1);
  return dir.startsWith("/") ? dir : `${ctx.cwd}/${dir}`;
}

const READERS = new Set(["cat", "nl", "head", "tail", "less", "more", "bat", "wc", "xxd", "hexdump", "file", "stat"]);
const SEARCHERS = new Set(["rg", "grep", "egrep", "fgrep", "ag", "find", "fd", "ls", "tree", "locate"]);
const WRAPPERS = new Set(["rtk", "sudo", "time", "env", "nice", "command", "exec"]);

/** What a shell command mostly does, judged from its first real command (after `cd …&&` and env assignments). */
export function shellKind(cmd: string): EventKind {
  for (const segment of cmd.split(/&&|\|\||;|\||\n/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!) || WRAPPERS.has(words[i]!))) i++;
    const word = words[i]?.replace(/^.*\//, "");
    if (!word || word === "cd" || word === "pushd" || word === "set") continue;
    const rest = words.slice(i + 1);
    if (word === "sed" || word === "perl") return rest.some((w) => /^-[A-Za-z]*i/.test(w)) ? "edit" : word === "sed" ? "read" : "bash";
    if (word === "awk") return "read";
    if (READERS.has(word)) return "read";
    if (SEARCHERS.has(word)) return "search";
    if (word === "git" && rest[0] === "grep") return "search";
    return "bash";
  }
  return "bash";
}

/** The value of `key: "…"` / `key: '…'` / ``key: `…` `` in JS source; undefined when it is not a literal. */
function stringArg(src: string, key: string): string | undefined {
  const m = src.match(new RegExp(`\\b${key}\\s*:\\s*(["'\`])((?:\\\\[\\s\\S]|(?!\\1)[^\\\\])*)\\1`));
  if (!m) return undefined;
  return m[2]!.replace(/\\(.)/g, (_, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
}

function commandString(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
    const shellIdx = v.findIndex((x) => x === "-lc" || x === "-c");
    return shellIdx >= 0 && v[shellIdx + 1] ? v[shellIdx + 1]! : v.join(" ");
  }
  return "";
}

function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    let s = "";
    for (const c of output) {
      if (typeof c?.text === "string") s += c.text;
      else if (c?.type === "input_image") s += " ".repeat(6000);
    }
    return s;
  }
  if (output && typeof output === "object") return JSON.stringify(output);
  return "";
}

/**
 * Direct exec_command output starts with a `Process exited with code N` header: that one is authoritative.
 * Code-mode cells print `exit_code: N` per command they ran; any non-zero one marks the cell failed.
 */
function exitFailed(text: string): boolean {
  const header = text.slice(0, 400).match(/Process exited with code (-?\d+)/);
  if (header) return header[1] !== "0";
  for (const m of text.matchAll(/\bexit_code["']?\s*[:=]\s*(-?\d+)/g)) if (m[1] !== "0") return true;
  return false;
}

function clip(s: string, n = 72): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
