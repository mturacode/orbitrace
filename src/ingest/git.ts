import { execFileSync } from "node:child_process";
import type { OrbitEvent } from "../core/types.js";

const REC = "\x1e";
const FLD = "\x1f";

export function gitLogArgs(limit: number): string[] {
  return ["log", "--reverse", "-n", String(limit), "--no-merges", "-M", "--name-status", `--format=${REC}%H${FLD}%at${FLD}%an${FLD}%s`];
}

/** Parses `git log --name-status` output produced with gitLogArgs into add/modify/delete events. */
export function parseGitLog(text: string): OrbitEvent[] {
  const out: OrbitEvent[] = [];
  for (const record of text.split(REC)) {
    if (!record.trim()) continue;
    const [header, ...lines] = record.split("\n");
    const [hash, at, author, subject] = (header ?? "").split(FLD);
    const t = Number(at) * 1000;
    if (!hash || !Number.isFinite(t)) continue;
    const agent = author || "unknown";
    const label = `${hash.slice(0, 7)} ${subject ?? ""}`.trim();
    for (const line of lines) {
      if (!line.trim()) continue;
      const [status, a, b] = line.split("\t");
      if (!status || !a) continue;
      const code = status[0];
      if (code === "A" || code === "C") out.push(ev(t, agent, "add", code === "C" && b ? b : a, label));
      else if (code === "M" || code === "T") out.push(ev(t, agent, "modify", a, label));
      else if (code === "D") out.push(ev(t, agent, "delete", a, label));
      else if (code === "R" && b) {
        out.push(ev(t, agent, "delete", a, label));
        out.push(ev(t, agent, "add", b, label));
      }
    }
  }
  return out;
}

function ev(t: number, agent: string, kind: "add" | "modify" | "delete", path: string, label: string): OrbitEvent {
  return { t, agent, kind, path, tokens: 0, label };
}

export function readGitHistory(cwd: string, limit: number): OrbitEvent[] {
  const text = execFileSync("git", gitLogArgs(limit), { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return parseGitLog(text);
}
