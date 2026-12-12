import { CLAUDE_TIMELINE, eventWeight, GIT_TIMELINE, Timeline, upperBound } from "./timeline.js";
import { FileTree } from "./tree.js";
import type { AgentInfo, EventKind, OrbitEvent, Snapshot, SourceMode } from "./types.js";

const EDIT_KINDS = new Set<EventKind>(["edit", "write", "add", "modify"]);

export interface AgentTrack {
  id: string;
  label: string;
  index: number;
  /** event indices with a node, in playback order */
  events: number[];
  pts: number[];
}

/**
 * Everything the viewer needs, independent of rendering: the tree, the playback timeline,
 * which node each event hits, when each node exists (git mode), and per-agent tracks.
 */
export class OrbitModel {
  readonly mode: SourceMode;
  readonly tree: FileTree;
  readonly timeline: Timeline;
  readonly nodeOf: number[] = [];
  readonly weight: number[] = [];
  /** weight of writes only (edit/write/add/modify), for the warm "changed" tint */
  readonly editWeight: number[] = [];
  /** weight of failures (and git deletes), for the red pulse */
  readonly errWeight: number[] = [];
  /** playback time a node appears; -Infinity for files that exist from the start */
  readonly birth: number[] = [];
  /** playback time a node is deleted; Infinity while alive */
  readonly death: number[] = [];
  readonly agents = new Map<string, AgentTrack>();
  /** bumps whenever nodes are added, so the renderer knows to re-layout */
  version = 0;
  title: string;
  subtitle: string;

  constructor(snap: Snapshot) {
    this.mode = snap.mode;
    this.title = snap.title;
    this.subtitle = snap.subtitle;
    this.tree = new FileTree(snap.title);
    this.timeline = new Timeline(snap.mode === "git" ? GIT_TIMELINE : CLAUDE_TIMELINE);
    this.birth.push(-Infinity);
    this.death.push(Infinity);
    for (const f of snap.files) this.ensureNode(f, -Infinity);
    for (const a of snap.agents) this.agentTrack(a);
    this.append(snap.events, snap.agents);
  }

  get eventCount(): number {
    return this.timeline.events.length;
  }

  append(events: readonly OrbitEvent[], agents: readonly AgentInfo[] = []): void {
    for (const a of agents) this.agentTrack(a);
    const sizeBefore = this.tree.size;
    const first = this.timeline.events.length;
    this.timeline.append(events);
    for (let i = first; i < this.timeline.events.length; i++) {
      const e = this.timeline.events[i]!;
      const pt = this.timeline.pt[i]!;
      let node = -1;
      if (e.path !== "") {
        node = this.ensureNode(e.path, this.mode === "git" ? pt : -Infinity);
        if (e.kind === "delete") this.death[node] = pt;
        else if (e.kind === "add" && this.death[node]! < pt) {
          this.death[node] = Infinity;
          this.birth[node] = pt;
        }
      }
      this.nodeOf.push(node);
      this.weight.push(eventWeight(e));
      this.editWeight.push(EDIT_KINDS.has(e.kind) ? eventWeight(e) : 0);
      this.errWeight.push(e.kind === "error" ? eventWeight(e) : e.kind === "delete" ? 0.6 : 0);
      if (node >= 0) {
        const track = this.agentTrack({ id: e.agent, label: e.agent });
        track.events.push(i);
        track.pts.push(pt);
      }
    }
    if (this.tree.size !== sizeBefore) this.version++;
  }

  /** node the agent is at, at playhead t (-1 before its first file event) */
  agentNodeAt(agent: AgentTrack, t: number): { node: number; event: number } {
    const k = upperBound(agent.pts, t);
    if (k === 0) return { node: -1, event: -1 };
    const ev = agent.events[k - 1]!;
    return { node: this.nodeOf[ev]!, event: ev };
  }

  /** 0..1 presence of a node at t (grows in over 0.4s after birth, shrinks out after death) */
  presence(node: number, t: number): number {
    const b = this.birth[node]!;
    const d = this.death[node]!;
    if (t < b) return 0;
    const grow = b === -Infinity ? 1 : Math.min(1, (t - b) / 0.4);
    if (t >= d) return Math.max(0, 1 - (t - d) / 0.6) * grow;
    return grow;
  }

  /** files ranked by heat, with ≈ tokens injected from them up to t */
  hotFiles(heat: ArrayLike<number>, t: number, limit = 8): { node: number; heat: number; tokens: number; touches: number }[] {
    const ranked: { node: number; heat: number }[] = [];
    for (let id = 1; id < this.tree.size; id++) {
      const h = heat[id] ?? 0;
      if (h > 0.02 && !this.tree.nodes[id]!.isDir) ranked.push({ node: id, heat: h });
    }
    ranked.sort((a, b) => b.heat - a.heat);
    const top = ranked.slice(0, limit);
    const want = new Map(top.map((r) => [r.node, { tokens: 0, touches: 0 }]));
    const end = this.timeline.countAt(t);
    for (let i = 0; i < end; i++) {
      const acc = want.get(this.nodeOf[i]!);
      if (!acc) continue;
      const e = this.timeline.events[i]!;
      acc.tokens += e.tokens;
      if (e.kind !== "result" && e.kind !== "think") acc.touches++;
    }
    return top.map((r) => ({ ...r, ...want.get(r.node)! }));
  }

  /** distinct files touched up to t */
  filesTouched(t: number): number {
    const end = this.timeline.countAt(t);
    const seen = new Set<number>();
    for (let i = 0; i < end; i++) {
      const n = this.nodeOf[i]!;
      if (n > 0 && !this.tree.nodes[n]!.isDir) seen.add(n);
    }
    return seen.size;
  }

  private agentTrack(a: AgentInfo): AgentTrack {
    let t = this.agents.get(a.id);
    if (!t) {
      t = { id: a.id, label: a.label, index: this.agents.size, events: [], pts: [] };
      this.agents.set(a.id, t);
    } else if (a.label !== a.id) t.label = a.label;
    return t;
  }

  private ensureNode(path: string, born: number): number {
    const before = this.tree.size;
    const id = this.tree.add(path);
    for (let n = before; n < this.tree.size; n++) {
      this.birth.push(born);
      this.death.push(Infinity);
    }
    // a folder exists as soon as anything inside it does
    let p = id;
    while (p > 0) {
      if (born < this.birth[p]!) this.birth[p] = born;
      p = this.tree.nodes[p]!.parent;
    }
    return id;
  }
}

/**
 * The client opens the stream before fetching the snapshot, so early batches may already be in it.
 * Given `have` events loaded and a batch ending at cumulative count `total`, return only the new part.
 */
export function unseenPart<T>(have: number, batch: readonly T[], total: number): T[] {
  const start = total - batch.length;
  if (total <= have) return [];
  return batch.slice(Math.max(0, have - start));
}
