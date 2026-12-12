import { describe, expect, it } from "vitest";
import { OrbitModel, unseenPart } from "../src/core/model.js";
import { heatAt } from "../src/core/timeline.js";
import type { OrbitEvent, Snapshot } from "../src/core/types.js";

const ev = (t: number, kind: OrbitEvent["kind"], path: string, agent = "main", tokens = 0): OrbitEvent => ({ t, agent, kind, path, tokens });

function snap(over: Partial<Snapshot>): Snapshot {
  return { mode: "claude", title: "demo", subtitle: "", files: [], events: [], agents: [], live: false, ...over };
}

describe("OrbitModel (claude mode)", () => {
  const m = new OrbitModel(
    snap({
      files: ["src/a.ts", "src/b.ts", "README.md"],
      agents: [{ id: "main", label: "agent" }],
      events: [ev(0, "think", ""), ev(0, "read", "src/a.ts"), ev(400, "result", "src/a.ts", "main", 900), ev(1000, "edit", "src/b.ts"), ev(1200, "read", "docs/new.md", "sub:x")],
    }),
  );

  it("maps events to nodes and grows the tree for unseen paths", () => {
    expect(m.nodeOf[0]).toBe(-1);
    expect(m.tree.nodes[m.nodeOf[1]!]!.path).toBe("src/a.ts");
    expect(m.tree.has("docs/new.md")).toBe(true);
    expect(m.presence(m.tree.get("src/a.ts")!, 0)).toBe(1);
    expect(m.editWeight.slice(0, 5).map((w) => w > 0)).toEqual([false, false, false, true, false]);
    expect(m.errWeight.every((w) => w === 0)).toBe(true);
  });

  it("tracks where each agent is at any playhead", () => {
    const main = m.agents.get("main")!;
    const sub = m.agents.get("sub:x")!;
    expect(main.label).toBe("agent");
    expect(m.agentNodeAt(main, 0).node).toBe(-1);
    expect(m.tree.nodes[m.agentNodeAt(main, m.timeline.pt[2]!).node]!.path).toBe("src/a.ts");
    expect(m.tree.nodes[m.agentNodeAt(main, m.timeline.duration).node]!.path).toBe("src/b.ts");
    expect(m.tree.nodes[m.agentNodeAt(sub, m.timeline.duration).node]!.path).toBe("docs/new.md");
  });

  it("ranks hot files with tokens and touches up to the playhead", () => {
    const t = m.timeline.pt[3]!;
    const heat = new Float32Array(m.tree.size);
    heatAt(m.timeline.pt, m.nodeOf, m.weight, t, 3, heat);
    const hot = m.hotFiles(heat, t);
    expect(hot.map((h) => m.tree.nodes[h.node]!.path)).toEqual(["src/b.ts", "src/a.ts"]);
    expect(hot[1]).toMatchObject({ tokens: 900, touches: 1 });
    expect(m.filesTouched(t)).toBe(2);
    expect(m.filesTouched(m.timeline.duration)).toBe(3);
  });

  it("bumps version only when live events add nodes", () => {
    const v = m.version;
    m.append([ev(2000, "read", "src/a.ts")]);
    expect(m.version).toBe(v);
    m.append([ev(2100, "write", "src/c.ts")], [{ id: "sub:y", label: "subagent 2" }]);
    expect(m.version).toBe(v + 1);
    expect(m.agents.get("sub:y")!.label).toBe("subagent 2");
  });
});

describe("OrbitModel (git mode)", () => {
  it("births files and their folders on first add and fades them out on delete", () => {
    const m = new OrbitModel(snap({ mode: "git", events: [ev(0, "add", "lib/x.ts", "Ada"), ev(100_000, "add", "lib/y.ts", "Bob"), ev(200_000, "delete", "lib/x.ts", "Bob")] }));
    const x = m.tree.get("lib/x.ts")!;
    const y = m.tree.get("lib/y.ts")!;
    const lib = m.tree.get("lib")!;
    const [p0, p1, p2] = m.timeline.pt as [number, number, number];
    expect(m.presence(y, p0)).toBe(0);
    expect(m.presence(lib, p0)).toBe(0);
    expect(m.presence(lib, p0 + 1)).toBe(1);
    expect(m.presence(y, p1 + 0.2)).toBeCloseTo(0.5);
    expect(m.presence(x, p2 - 0.01)).toBe(1);
    expect(m.presence(x, p2 + 1)).toBe(0);
    expect([...m.agents.keys()]).toEqual(["Ada", "Bob"]);
  });
});

describe("unseenPart", () => {
  it("drops batches the snapshot already holds and trims a partial overlap", () => {
    expect(unseenPart(5, ["d", "e"], 5)).toEqual([]);
    expect(unseenPart(5, ["e", "f", "g"], 7)).toEqual(["f", "g"]);
    expect(unseenPart(5, ["f", "g"], 7)).toEqual(["f", "g"]);
    expect(unseenPart(0, ["a"], 1)).toEqual(["a"]);
  });
});
