import type { EventKind, OrbitEvent } from "./types.js";

export interface TimelineOptions {
  /** idle gaps longer than this (ms of wall clock) are squeezed down to it */
  gapCapMs: number;
  /** seconds between events that share a timestamp, so parallel calls stay visible */
  stagger: number;
  /** seconds of lead-in before the first event */
  lead: number;
}

export const CLAUDE_TIMELINE: TimelineOptions = { gapCapMs: 2500, stagger: 0.06, lead: 0.6 };
export const GIT_TIMELINE: TimelineOptions = { gapCapMs: 450, stagger: 0.02, lead: 0.6 };

/**
 * Append-only event timeline on a compressed playback clock (`pt`, seconds).
 * Prefix sums make every counter an O(log n) lookup at any playhead position.
 */
export class Timeline {
  readonly events: OrbitEvent[] = [];
  readonly pt: number[] = [];
  readonly freshPrefix: number[] = [0];
  readonly injectedPrefix: number[] = [0];
  readonly errorPrefix: number[] = [0];
  readonly toolPrefix: number[] = [0];
  /** latest context size seen at or before event i (0 if none yet) */
  readonly contextAt: number[] = [];

  constructor(private readonly opts: TimelineOptions) {}

  get duration(): number {
    const last = this.pt[this.pt.length - 1];
    return last === undefined ? 0 : last + 1.5;
  }

  append(events: readonly OrbitEvent[]): void {
    for (const e of events) {
      const prev = this.events[this.events.length - 1];
      let pt: number;
      if (!prev) pt = this.opts.lead;
      else {
        const gap = Math.max(0, e.t - prev.t);
        const prevPt = this.pt[this.pt.length - 1]!;
        pt = gap === 0 ? prevPt + this.opts.stagger : prevPt + Math.max(Math.min(gap, this.opts.gapCapMs) / 1000, this.opts.stagger);
      }
      this.events.push(e);
      this.pt.push(pt);
      const i = this.events.length - 1;
      this.freshPrefix.push(this.freshPrefix[i]! + (e.usage?.fresh ?? 0));
      this.injectedPrefix.push(this.injectedPrefix[i]! + e.tokens);
      this.errorPrefix.push(this.errorPrefix[i]! + (e.kind === "error" ? 1 : 0));
      this.toolPrefix.push(this.toolPrefix[i]! + (isToolCall(e.kind) ? 1 : 0));
      this.contextAt.push(e.usage ? e.usage.context : i > 0 ? this.contextAt[i - 1]! : 0);
    }
  }

  /** number of events with pt <= t */
  countAt(t: number): number {
    return upperBound(this.pt, t);
  }

  statsAt(t: number): { fresh: number; injected: number; errors: number; tools: number; context: number; events: number; wallMs: number } {
    const c = this.countAt(t);
    const first = this.events[0];
    const lastSeen = c > 0 ? this.events[c - 1] : undefined;
    return {
      fresh: this.freshPrefix[c]!,
      injected: this.injectedPrefix[c]!,
      errors: this.errorPrefix[c]!,
      tools: this.toolPrefix[c]!,
      context: c > 0 ? this.contextAt[c - 1]! : 0,
      events: c,
      wallMs: first && lastSeen ? lastSeen.t - first.t : 0,
    };
  }
}

export function isToolCall(kind: EventKind): boolean {
  return kind === "read" || kind === "edit" || kind === "write" || kind === "search" || kind === "bash" || kind === "tool";
}

export const KIND_WEIGHT: Record<EventKind, number> = {
  read: 1,
  edit: 1.7,
  write: 1.9,
  search: 0.55,
  bash: 0.8,
  tool: 0.5,
  think: 0,
  result: 0.35,
  error: 2.6,
  add: 1.6,
  modify: 1.1,
  delete: 1.8,
};

export function eventWeight(e: OrbitEvent): number {
  const base = KIND_WEIGHT[e.kind];
  if (e.kind === "result") return base + Math.log10(1 + e.tokens) * 0.25;
  return base;
}

/**
 * Heat of every node at playhead `t`: sum over past events of weight * exp(-(t - pt)/tau).
 * Events older than 8 tau are skipped (they contribute < 0.04%).
 */
export function heatAt(
  pt: readonly number[],
  nodeOf: ArrayLike<number>,
  weight: ArrayLike<number>,
  t: number,
  tau: number,
  out: Float32Array,
  lastEventOut?: Int32Array,
): void {
  out.fill(0);
  lastEventOut?.fill(-1);
  const end = upperBound(pt, t);
  const start = lowerBound(pt, t - 8 * tau);
  for (let i = start; i < end; i++) {
    const node = nodeOf[i]!;
    if (node < 0) continue;
    out[node] = out[node]! + weight[i]! * Math.exp(-(t - pt[i]!) / tau);
    if (lastEventOut) lastEventOut[node] = i;
  }
}

/** Incremental form of heatAt for forward playback: decay, then add events in (from, to]. */
export function advanceHeat(
  pt: readonly number[],
  nodeOf: ArrayLike<number>,
  weight: ArrayLike<number>,
  from: number,
  to: number,
  tau: number,
  heat: Float32Array,
  onEvent?: (index: number) => void,
): void {
  const decay = Math.exp(-(to - from) / tau);
  for (let i = 0; i < heat.length; i++) heat[i] = heat[i]! * decay;
  const start = upperBound(pt, from);
  const end = upperBound(pt, to);
  for (let i = start; i < end; i++) {
    const node = nodeOf[i]!;
    onEvent?.(i);
    if (node < 0) continue;
    heat[node] = heat[node]! + weight[i]! * Math.exp(-(to - pt[i]!) / tau);
  }
}

export function upperBound(a: readonly number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function lowerBound(a: readonly number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
