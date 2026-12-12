import type { EventKind, OrbitEvent } from "../core/types.js";
import { bashPaths, normalizePath, type PathContext } from "./paths.js";

export interface SessionMeta {
  cwd?: string;
  gitBranch?: string;
  model?: string;
  sessionId?: string;
}

/** What a session source needs from a log parser: Claude Code and Codex CLI each have one. */
export interface SessionParser {
  readonly meta: SessionMeta;
  pushLine(line: string): OrbitEvent[];
  pushText(text: string): OrbitEvent[];
}

interface PendingTool {
  paths: string[];
  tool: string;
}

const MAX_PATHS_PER_CALL = 6;

/**
 * Streaming parser for Claude Code session JSONL. Feed it lines in file order.
 * Usage is counted once per assistant message id (Claude Code repeats it on every
 * content-block line of the same message).
 */
export class ClaudeSessionParser implements SessionParser {
  readonly meta: SessionMeta = {};
  private readonly seenMessages = new Set<string>();
  private readonly pending = new Map<string, PendingTool>();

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
    if (!d || (d.type !== "assistant" && d.type !== "user")) return [];
    if (typeof d.cwd === "string" && !this.meta.cwd) this.meta.cwd = d.cwd;
    if (typeof d.gitBranch === "string" && d.gitBranch) this.meta.gitBranch = d.gitBranch;
    if (typeof d.sessionId === "string" && !this.meta.sessionId) this.meta.sessionId = d.sessionId;
    const cwd = this.ctx.cwd ?? this.meta.cwd;
    if (!cwd) return [];
    const ctx: PathContext = { ...this.ctx, cwd };
    const t = Date.parse(d.timestamp);
    if (!Number.isFinite(t)) return [];
    const msg = d.message ?? {};
    const content: any[] = Array.isArray(msg.content) ? msg.content : [];
    const out: OrbitEvent[] = [];

    if (d.type === "assistant") {
      if (typeof msg.model === "string" && msg.model !== "<synthetic>") this.meta.model = msg.model;
      const id: string | undefined = msg.id;
      if (id && !this.seenMessages.has(id) && msg.usage) {
        this.seenMessages.add(id);
        const u = msg.usage;
        const input = num(u.input_tokens);
        const write = num(u.cache_creation_input_tokens);
        const read = num(u.cache_read_input_tokens);
        const output = num(u.output_tokens);
        out.push({
          t,
          agent: this.agent,
          kind: "think",
          path: "",
          tokens: 0,
          label: this.meta.model,
          usage: { fresh: input + write + output, context: input + write + read },
        });
      }
      for (const block of content) {
        if (block?.type !== "tool_use") continue;
        const tool = String(block.name ?? "tool");
        const kind = kindOf(tool);
        const paths = extractPaths(tool, block.input ?? {}, ctx);
        if (typeof block.id === "string") this.pending.set(block.id, { paths, tool });
        const label = labelFor(tool, block.input ?? {});
        if (paths.length === 0) out.push({ t, agent: this.agent, kind, path: "", tokens: 0, tool, label });
        // a bare tool name ("Read") says less than the path it touched, so the ticker falls back to the path
        const fileLabel = label === tool.replace(/^mcp__.*__/, "") ? undefined : label;
        for (const path of paths) out.push({ t, agent: this.agent, kind, path, tokens: 0, tool, label: fileLabel });
      }
    } else {
      for (const block of content) {
        if (block?.type !== "tool_result") continue;
        const p = this.pending.get(block.tool_use_id);
        this.pending.delete(block.tool_use_id);
        const tokens = Math.ceil(textLength(block.content) / 4);
        const kind: EventKind = block.is_error ? "error" : "result";
        const paths = p && p.paths.length ? p.paths : [""];
        const share = Math.round(tokens / paths.length);
        for (const path of paths) out.push({ t, agent: this.agent, kind, path, tokens: share, tool: p?.tool });
      }
    }
    return out;
  }
}

export function kindOf(tool: string): EventKind {
  const name = tool.replace(/^mcp__.*__/, "");
  if (name === "Read" || name === "NotebookRead") return "read";
  if (name === "Edit" || name === "MultiEdit" || name === "NotebookEdit") return "edit";
  if (name === "Write") return "write";
  if (name === "Grep" || name === "Glob" || name === "LS" || name === "ctx_search") return "search";
  if (name === "Bash" || name === "BashOutput" || name === "ctx_execute" || name === "ctx_batch") return "bash";
  return "tool";
}

export function extractPaths(tool: string, input: Record<string, unknown>, ctx: PathContext): string[] {
  const paths: string[] = [];
  const add = (p: unknown) => {
    if (typeof p !== "string" || !p.trim()) return;
    const rel = normalizePath(p, ctx);
    if (!paths.includes(rel)) paths.push(rel);
  };
  add(input.file_path);
  add(input.notebook_path);
  add(input.file);
  if (typeof input.path === "string") add(input.path);
  const kind = kindOf(tool);
  if (kind === "search" && paths.length === 0 && (input.pattern !== undefined || input.queries !== undefined)) paths.push(".");
  if (kind === "bash") {
    const cmd = typeof input.command === "string" ? input.command : input.language === "shell" && typeof input.code === "string" ? input.code : "";
    if (cmd) for (const p of bashPaths(cmd, ctx)) if (!paths.includes(p)) paths.push(p);
  }
  return paths.slice(0, MAX_PATHS_PER_CALL);
}

function labelFor(tool: string, input: Record<string, unknown>): string {
  const short = tool.replace(/^mcp__.*__/, "");
  if (typeof input.description === "string" && input.description) return `${short}: ${clip(input.description)}`;
  if (typeof input.command === "string") return `${short}: ${clip(input.command)}`;
  if (typeof input.pattern === "string") return `${short}: ${clip(input.pattern)}`;
  return short;
}

function clip(s: string, n = 72): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function textLength(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) {
    let n = 0;
    for (const c of content) {
      if (typeof c?.text === "string") n += c.text.length;
      else if (c?.type === "image") n += 6000;
    }
    return n;
  }
  return 0;
}
