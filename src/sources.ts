import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { AgentInfo, OrbitEvent, Snapshot } from "./core/types.js";
import { ClaudeSessionParser } from "./ingest/claude.js";
import { latestSession, listRepoFiles, projectDirFor, subagentFiles } from "./ingest/discover.js";
import { readGitHistory } from "./ingest/git.js";

/** `total` is the source's event count after this batch, so a client that loaded a snapshot of N events can drop the overlap. */
export type SourceMessage = { type: "events"; events: OrbitEvent[]; agents: AgentInfo[]; total: number } | { type: "reset" };

export interface Source {
  snapshot(): Snapshot;
  subscribe(fn: (msg: SourceMessage) => void): () => void;
  close(): void;
}

/** Reads complete lines appended to a file since the last call. */
export class JsonlTail {
  private offset = 0;
  private partial = "";

  constructor(readonly file: string) {}

  readNew(): string[] {
    let size: number;
    try {
      size = statSync(this.file).size;
    } catch {
      return [];
    }
    if (size < this.offset) {
      this.offset = 0;
      this.partial = "";
    }
    if (size === this.offset) return [];
    const fd = openSync(this.file, "r");
    try {
      const buf = Buffer.alloc(size - this.offset);
      let read = 0;
      while (read < buf.length) {
        const n = readSync(fd, buf, read, buf.length - read, this.offset + read);
        if (n <= 0) break;
        read += n;
      }
      this.offset += read;
      const text = this.partial + buf.subarray(0, read).toString("utf8");
      const lines = text.split("\n");
      this.partial = lines.pop() ?? "";
      return lines.filter((l) => l.trim());
    } finally {
      closeSync(fd);
    }
  }
}

class Emitter {
  private readonly subs = new Set<(msg: SourceMessage) => void>();
  subscribe(fn: (msg: SourceMessage) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  emit(msg: SourceMessage): void {
    for (const fn of this.subs) fn(msg);
  }
}

interface AgentStream {
  info: AgentInfo;
  tail: JsonlTail;
  parser: ClaudeSessionParser;
}

export class ClaudeSource implements Source {
  private readonly emitter = new Emitter();
  private readonly events: OrbitEvent[] = [];
  private readonly streams: AgentStream[] = [];
  private readonly files: string[];
  private readonly known: Set<string>;
  private readonly cwd: string;
  private timer?: NodeJS.Timeout;
  private tick = 0;

  constructor(
    private readonly sessionFile: string,
    cwdHint: string | undefined,
    private readonly live: boolean,
  ) {
    const probe = new ClaudeSessionParser("main", { home: homedir(), cwd: "/" });
    probe.pushText(new JsonlTail(sessionFile).readNew().slice(0, 50).join("\n"));
    this.cwd = cwdHint ?? probe.meta.cwd ?? process.cwd();
    this.files = listRepoFiles(this.cwd);
    this.known = new Set<string>();
    for (const f of this.files) {
      const parts = f.split("/");
      for (let i = 1; i <= parts.length; i++) this.known.add(parts.slice(0, i).join("/"));
    }
    this.addStream(sessionFile, { id: "main", label: "agent" });
    for (const f of subagentFiles(sessionFile)) this.addStream(f, this.subInfo(f));
    for (const s of this.streams) this.events.push(...this.drain(s));
    this.events.sort((a, b) => a.t - b.t);
    if (live) this.timer = setInterval(() => this.poll(), 250);
  }

  private subInfo(file: string): AgentInfo {
    const n = this.streams.length;
    return { id: `sub:${basename(file, ".jsonl")}`, label: `subagent ${n}` };
  }

  private addStream(file: string, info: AgentInfo): void {
    const known = this.known;
    const parser = new ClaudeSessionParser(info.id, {
      cwd: this.cwd,
      home: homedir(),
      isKnown: known.size ? (rel) => known.has(rel) : undefined,
    });
    this.streams.push({ info, tail: new JsonlTail(file), parser });
  }

  private drain(s: AgentStream): OrbitEvent[] {
    const out: OrbitEvent[] = [];
    for (const line of s.tail.readNew()) out.push(...s.parser.pushLine(line));
    return out;
  }

  private poll(): void {
    this.tick++;
    if (this.tick % 4 === 0) {
      const have = new Set(this.streams.map((s) => s.tail.file));
      for (const f of subagentFiles(this.sessionFile)) if (!have.has(f)) this.addStream(f, this.subInfo(f));
    }
    const fresh: OrbitEvent[] = [];
    for (const s of this.streams) fresh.push(...this.drain(s));
    if (!fresh.length) return;
    fresh.sort((a, b) => a.t - b.t);
    this.events.push(...fresh);
    this.emitter.emit({ type: "events", events: fresh, agents: this.agents(), total: this.events.length });
  }

  private agents(): AgentInfo[] {
    return this.streams.map((s) => s.info);
  }

  snapshot(): Snapshot {
    const main = this.streams[0]!.parser.meta;
    const project = basename(this.cwd);
    const bits = [main.gitBranch && `⎇ ${main.gitBranch}`, main.model, `session ${(main.sessionId ?? basename(this.sessionFile)).slice(0, 8)}`];
    return {
      mode: "claude",
      title: project,
      subtitle: bits.filter(Boolean).join("  ·  "),
      files: this.files,
      events: this.events,
      agents: this.agents(),
      live: this.live,
    };
  }

  subscribe(fn: (msg: SourceMessage) => void): () => void {
    return this.emitter.subscribe(fn);
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

export class GitSource implements Source {
  private readonly events: OrbitEvent[];
  private readonly agentList: AgentInfo[];

  constructor(
    private readonly cwd: string,
    limit: number,
  ) {
    this.events = readGitHistory(cwd, limit);
    const authors = [...new Set(this.events.map((e) => e.agent))];
    this.agentList = authors.map((a) => ({ id: a, label: a }));
  }

  snapshot(): Snapshot {
    const commits = new Set(this.events.map((e) => e.label?.slice(0, 7))).size;
    return {
      mode: "git",
      title: basename(this.cwd),
      subtitle: `${commits} commits  ·  ${this.agentList.length} authors`,
      files: [],
      events: this.events,
      agents: this.agentList,
      live: false,
    };
  }

  subscribe(): () => void {
    return () => {};
  }

  close(): void {}
}

/** Waits for a new Claude Code session in `cwd`, then becomes a live ClaudeSource. */
export class WaitingSource implements Source {
  private readonly emitter = new Emitter();
  private inner?: ClaudeSource;
  private unsubInner?: () => void;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly cwd: string,
    since: number,
    onAttach?: (file: string) => void,
  ) {
    const dir = projectDirFor(cwd);
    this.timer = setInterval(() => {
      if (this.inner) return;
      const file = latestSession(dir, since);
      if (!file) return;
      this.inner = new ClaudeSource(file, cwd, true);
      this.unsubInner = this.inner.subscribe((m) => this.emitter.emit(m));
      onAttach?.(file);
      this.emitter.emit({ type: "reset" });
    }, 400);
  }

  snapshot(): Snapshot {
    if (this.inner) return this.inner.snapshot();
    return {
      mode: "waiting",
      title: basename(this.cwd),
      subtitle: "waiting for the agent to start…",
      files: listRepoFiles(this.cwd),
      events: [],
      agents: [],
      live: true,
    };
  }

  subscribe(fn: (msg: SourceMessage) => void): () => void {
    return this.emitter.subscribe(fn);
  }

  close(): void {
    clearInterval(this.timer);
    this.unsubInner?.();
    this.inner?.close();
  }
}
