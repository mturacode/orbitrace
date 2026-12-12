import { describe, expect, it } from "vitest";
import { computeLayout } from "../src/core/layout.js";
import { advanceHeat, CLAUDE_TIMELINE, heatAt, Timeline } from "../src/core/timeline.js";
import { FileTree } from "../src/core/tree.js";
import type { OrbitEvent } from "../src/core/types.js";

function tree(paths: string[]): FileTree {
  const t = new FileTree("demo");
  for (const p of paths) t.add(p);
  return t;
}

describe("FileTree", () => {
  it("creates ancestors once and tracks depth and top-level group", () => {
    const t = tree(["src/a.ts", "src/lib/b.ts", "README.md", "./src/c.ts"]);
    expect(t.nodes.map((n) => n.path)).toEqual([".", "src", "src/a.ts", "src/lib", "src/lib/b.ts", "README.md", "src/c.ts"]);
    expect(t.nodes[t.get("src/lib/b.ts")!]!.depth).toBe(3);
    expect(t.nodes[t.get("src/lib/b.ts")!]!.group).toBe(0);
    expect(t.nodes[t.get("README.md")!]!.group).toBe(1);
    expect(t.get(".")).toBe(0);
    expect(t.add("src/")).toBe(t.get("src"));
  });
});

describe("computeLayout", () => {
  const files = Array.from({ length: 400 }, (_, i) => `pkg${i % 7}/mod${i % 13}/file${i}.ts`);
  const t = tree(files);

  it("is deterministic and finite, with the root at the centre", () => {
    const a = computeLayout(t);
    const b = computeLayout(t);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(a.every(Number.isFinite)).toBe(true);
    expect([a[0], a[1], a[2]]).toEqual([0, 0, 0]);
  });

  it("pushes deeper nodes further out and keeps siblings closer than strangers", () => {
    const p = computeLayout(t);
    const r = (id: number) => Math.hypot(p[id * 3]!, p[id * 3 + 1]!, p[id * 3 + 2]!);
    const dist = (a: number, b: number) => Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 1]! - p[b * 3 + 1]!, p[a * 3 + 2]! - p[b * 3 + 2]!);
    for (const n of t.nodes) if (n.parent > 0) expect(r(n.id)).toBeGreaterThan(r(n.parent) * 0.9);
    const dir = t.get("pkg0/mod0")!;
    const kids = t.nodes[dir]!.children;
    const stranger = t.get("pkg3")!;
    const strangerKid = t.nodes[t.nodes[stranger]!.children[0]!]!.children[0]!;
    expect(dist(kids[0]!, kids[1]!)).toBeLessThan(dist(kids[0]!, strangerKid));
  });
});

function ev(t: number, kind: OrbitEvent["kind"], path = "", extra: Partial<OrbitEvent> = {}): OrbitEvent {
  return { t, agent: "main", kind, path, tokens: 0, ...extra };
}

describe("Timeline", () => {
  it("compresses idle gaps and staggers simultaneous events", () => {
    const tl = new Timeline(CLAUDE_TIMELINE);
    tl.append([ev(0, "read", "a"), ev(0, "read", "b"), ev(1000, "edit", "a"), ev(600_000, "write", "c")]);
    expect(tl.pt[0]).toBeCloseTo(0.6);
    expect(tl.pt[1]).toBeCloseTo(0.66);
    expect(tl.pt[2]).toBeCloseTo(1.66);
    expect(tl.pt[3]).toBeCloseTo(4.16);
  });

  it("answers counters at any playhead with prefix sums", () => {
    const tl = new Timeline(CLAUDE_TIMELINE);
    tl.append([
      ev(0, "think", "", { usage: { fresh: 100, context: 1000 } }),
      ev(0, "read", "a"),
      ev(500, "result", "a", { tokens: 300 }),
      ev(900, "think", "", { usage: { fresh: 50, context: 1400 } }),
      ev(900, "bash", "b"),
      ev(1500, "error", "b", { tokens: 20 }),
    ]);
    expect(tl.statsAt(0)).toMatchObject({ fresh: 0, events: 0, context: 0 });
    const mid = tl.statsAt(tl.pt[2]!);
    expect(mid).toMatchObject({ fresh: 100, injected: 300, tools: 1, errors: 0, context: 1000, events: 3 });
    const end = tl.statsAt(tl.duration);
    expect(end).toMatchObject({ fresh: 150, injected: 320, tools: 2, errors: 1, context: 1400, events: 6, wallMs: 1500 });
  });
});

describe("heat", () => {
  it("incremental playback matches a from-scratch seek", () => {
    const pt = [0.5, 0.7, 1.0, 1.0, 2.5, 3.0, 7.0];
    const nodeOf = Int32Array.from([1, 2, 1, -1, 3, 1, 2]);
    const weight = Float32Array.from([1, 1, 2, 1, 1, 0.5, 3]);
    const tau = 2;
    const live = new Float32Array(4);
    let t = 0;
    while (t < 8) {
      advanceHeat(pt, nodeOf, weight, t, t + 1 / 60, tau, live);
      t += 1 / 60;
    }
    const seek = new Float32Array(4);
    heatAt(pt, nodeOf, weight, t, tau, seek);
    for (let i = 0; i < 4; i++) expect(live[i]).toBeCloseTo(seek[i]!, 3);
    expect(seek[2]!).toBeGreaterThan(seek[1]!);
  });

  it("reports the last event per node and decays to zero", () => {
    const pt = [1, 2, 3];
    const nodeOf = Int32Array.from([1, 1, 2]);
    const weight = Float32Array.from([1, 1, 1]);
    const heat = new Float32Array(3);
    const last = new Int32Array(3);
    heatAt(pt, nodeOf, weight, 3, 1, heat, last);
    expect(Array.from(last)).toEqual([-1, 1, 2]);
    heatAt(pt, nodeOf, weight, 1000, 1, heat, last);
    expect(Array.from(heat)).toEqual([0, 0, 0]);
  });
});
