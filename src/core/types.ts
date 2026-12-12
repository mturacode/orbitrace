export type EventKind =
  | "read"
  | "edit"
  | "write"
  | "search"
  | "bash"
  | "tool"
  | "think"
  | "result"
  | "error"
  | "add"
  | "modify"
  | "delete";

export interface Usage {
  /** input + cache writes + output: tokens newly paid for in this turn */
  fresh: number;
  /** full prompt size of this turn: input + cache reads + cache writes */
  context: number;
}

export interface OrbitEvent {
  /** wall-clock ms since epoch */
  t: number;
  agent: string;
  kind: EventKind;
  /** repo-relative path; "" means the agent itself (no file) */
  path: string;
  /** estimated tokens this event injected into context (tool output length / 4) */
  tokens: number;
  tool?: string;
  label?: string;
  usage?: Usage;
}

export interface AgentInfo {
  id: string;
  label: string;
}

export type SourceMode = "claude" | "codex" | "git" | "waiting";

export interface Snapshot {
  mode: SourceMode;
  title: string;
  subtitle: string;
  files: string[];
  events: OrbitEvent[];
  agents: AgentInfo[];
  live: boolean;
}

export const OUTSIDE = "⟨outside⟩";
