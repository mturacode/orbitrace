export interface TreeNode {
  id: number;
  path: string;
  name: string;
  parent: number;
  depth: number;
  isDir: boolean;
  children: number[];
  /** index of the depth-1 ancestor among root's children; -1 for root */
  group: number;
}

/** Repo file tree. Node 0 is the root (path "."). Paths are repo-relative with "/" separators. */
export class FileTree {
  readonly nodes: TreeNode[] = [];
  private readonly byPath = new Map<string, number>();

  constructor(rootName = ".") {
    this.nodes.push({ id: 0, path: ".", name: rootName, parent: -1, depth: 0, isDir: true, children: [], group: -1 });
    this.byPath.set(".", 0);
  }

  get size(): number {
    return this.nodes.length;
  }

  get(path: string): number | undefined {
    return this.byPath.get(clean(path));
  }

  has(path: string): boolean {
    return this.byPath.has(clean(path));
  }

  /** Adds a path and its missing ancestors; returns the node id. `asDir` marks the leaf as a directory. */
  add(path: string, asDir = false): number {
    const p = clean(path);
    const existing = this.byPath.get(p);
    if (existing !== undefined) {
      if (asDir) this.nodes[existing]!.isDir = true;
      return existing;
    }
    const parts = p.split("/");
    let parent = 0;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i]!;
      let id = this.byPath.get(acc);
      const last = i === parts.length - 1;
      if (id === undefined) {
        const parentNode = this.nodes[parent]!;
        id = this.nodes.length;
        this.nodes.push({
          id,
          path: acc,
          name: parts[i]!,
          parent,
          depth: i + 1,
          isDir: !last || asDir,
          children: [],
          group: parent === 0 ? parentNode.children.length : parentNode.group,
        });
        parentNode.children.push(id);
        this.byPath.set(acc, id);
      } else if (!last) {
        this.nodes[id]!.isDir = true;
      }
      parent = id;
    }
    return parent;
  }

  maxDepth(): number {
    let d = 0;
    for (const n of this.nodes) if (n.depth > d) d = n.depth;
    return d;
  }
}

function clean(path: string): string {
  if (path === "" || path === "." || path === "./") return ".";
  return path.replace(/^\.\//, "").replace(/\/+$/, "").replace(/\/{2,}/g, "/");
}
