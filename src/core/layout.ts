import type { FileTree } from "./tree.js";

export interface LayoutOptions {
  /** outer radius; defaults to a size-aware value */
  radius?: number;
}

/**
 * Deterministic 3D layout. Leaves are laid along a pole-to-pole sphere spiral in sorted
 * depth-first order, so siblings land next to each other; a directory sits at the mean
 * direction of its leaves. Distance from the centre grows with depth, which makes folders
 * read as branches growing out of the root.
 */
export function computeLayout(tree: FileTree, opts: LayoutOptions = {}): Float32Array {
  const n = tree.size;
  const out = new Float32Array(n * 3);
  const leaves: number[] = [];
  collectLeaves(tree, 0, leaves);
  const count = Math.max(leaves.length, 1);
  const radius = opts.radius ?? 30 + 9 * Math.log2(count + 1);
  const maxDepth = Math.max(tree.maxDepth(), 1);

  const dir = new Float64Array(n * 3);
  let phi = 0;
  for (let i = 0; i < leaves.length; i++) {
    const z = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    if (i > 0) phi += 3.6 / Math.sqrt(count) / Math.max(r, 1e-3);
    const id = leaves[i]!;
    dir[id * 3] = r * Math.cos(phi);
    dir[id * 3 + 1] = z;
    dir[id * 3 + 2] = r * Math.sin(phi);
  }

  // Post-order accumulation: a directory's direction is the sum of its leaves' directions.
  for (let id = n - 1; id > 0; id--) {
    const p = tree.nodes[id]!.parent;
    if (p > 0) {
      for (let k = 0; k < 3; k++) dir[p * 3 + k] = dir[p * 3 + k]! + dir[id * 3 + k]!;
    }
  }

  for (let id = 1; id < n; id++) {
    const node = tree.nodes[id]!;
    let x = dir[id * 3]!;
    let y = dir[id * 3 + 1]!;
    let z = dir[id * 3 + 2]!;
    let len = Math.hypot(x, y, z);
    if (len < 1e-9) {
      [x, y, z] = hashDir(node.path);
      len = 1;
    }
    const shell = radius * Math.pow(node.depth / maxDepth, 0.62);
    const j = 1 + (hash01(node.path) - 0.5) * 0.12;
    out[id * 3] = (x / len) * shell * j;
    out[id * 3 + 1] = (y / len) * shell * j;
    out[id * 3 + 2] = (z / len) * shell * j;
  }
  return out;
}

function collectLeaves(tree: FileTree, id: number, acc: number[]): void {
  const node = tree.nodes[id]!;
  if (node.children.length === 0) {
    if (id !== 0) acc.push(id);
    return;
  }
  const kids = [...node.children].sort((a, b) => {
    const na = tree.nodes[a]!;
    const nb = tree.nodes[b]!;
    if (na.isDir !== nb.isDir) return na.isDir ? -1 : 1;
    return na.name < nb.name ? -1 : na.name > nb.name ? 1 : 0;
  });
  for (const k of kids) collectLeaves(tree, k, acc);
}

export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

function hashDir(s: string): [number, number, number] {
  const u = hash01(s);
  const v = hash01(`${s}#`);
  const theta = u * Math.PI * 2;
  const z = v * 2 - 1;
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(theta), z, r * Math.sin(theta)];
}
