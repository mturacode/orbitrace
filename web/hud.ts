import type { OrbitModel } from "../src/core/model.js";
import { SPEEDS } from "../src/core/playback.js";
import type { OrbitEvent } from "../src/core/types.js";


export interface HudCallbacks {
  seek(t: number): void;
  togglePlay(): void;
  setSpeed(s: number): void;
  goLive(): void;
  record(): void;
  colorOf(agent: string): string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

export function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${pad(m)}m` : `${m}m ${pad(s % 60)}s`;
}

const KIND_TAG: Record<string, string> = {
  read: "READ",
  edit: "EDIT",
  write: "WRITE",
  search: "FIND",
  bash: "RUN",
  tool: "TOOL",
  error: "FAIL",
  add: "ADD",
  modify: "MOD",
  delete: "DEL",
};

/** Glass HUD: stats, hot files, event ticker and the time-travel scrubber. */
export class Hud {
  private model: OrbitModel | null = null;
  private lastStats = -1;
  private lastHist = -1;
  private histEvents = -1;
  private pendingTicks: OrbitEvent[] = [];
  private dragging = false;
  private readonly speedButtons: HTMLButtonElement[] = [];

  constructor(private readonly cb: HudCallbacks) {
    const speeds = $("speeds");
    for (const s of SPEEDS) {
      const b = document.createElement("button");
      b.textContent = `${s}×`;
      b.onclick = () => cb.setSpeed(s);
      speeds.appendChild(b);
      this.speedButtons.push(b);
    }
    $("play").onclick = () => cb.togglePlay();
    $("live").onclick = () => cb.goLive();
    $("rec").onclick = () => cb.record();

    const track = $("track");
    const seekAt = (x: number) => {
      const r = track.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (x - r.left) / r.width));
      if (this.model) cb.seek(f * this.model.timeline.duration);
    };
    track.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      track.setPointerCapture(e.pointerId);
      seekAt(e.clientX);
    });
    track.addEventListener("pointermove", (e) => this.dragging && seekAt(e.clientX));
    track.addEventListener("pointerup", () => (this.dragging = false));

    window.addEventListener("keydown", (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.code === "Space") {
        e.preventDefault();
        cb.togglePlay();
      } else if (e.key === "l" || e.key === "L") cb.goLive();
      else if (e.key === "r" || e.key === "R") cb.record();
      else if (e.key >= "1" && e.key <= "4") cb.setSpeed(SPEEDS[Number(e.key) - 1]!);
    });
    window.addEventListener("resize", () => (this.histEvents = -1));
  }

  setModel(model: OrbitModel, live: boolean): void {
    this.model = model;
    this.histEvents = -1;
    this.lastStats = -1;
    this.pendingTicks = [];
    $("ticker").replaceChildren();
    $("title").textContent = model.title;
    $("subtitle").textContent = model.subtitle;
    $("live").hidden = !live;
    const git = model.mode === "git";
    $("ctx-label").textContent = git ? "commit" : "context window";
    $("s1-label").textContent = git ? "commits" : "fresh tokens";
    $("s2-label").textContent = git ? "authors" : "≈ tool output";
    $("s3-label").textContent = git ? "file changes" : "tool calls";
    $("s4-label").textContent = git ? "files" : "files touched";
    ($("s5").parentElement as HTMLElement).style.display = git ? "none" : "";
    $("s2-label").title = git ? "" : "Tokens injected by tool results, estimated as characters / 4.";
    $("s1-label").title = git ? "" : "input + cache writes + output, deduplicated per API message.";
    $("hot").querySelector("h3")!.firstChild!.textContent = git ? "recently changed " : "hot files ";
    ($("hot").querySelector(".hint") as HTMLElement).style.display = git ? "none" : "";
    document.title = `orbitrace · ${model.title}`;
  }

  setState(playing: boolean, speed: number, follow: boolean): void {
    $("play").textContent = playing ? "❚❚" : "▶";
    this.speedButtons.forEach((b, i) => b.classList.toggle("on", SPEEDS[i] === speed && !follow));
    $("live").classList.toggle("on", follow);
  }

  setRecording(left: number | null): void {
    const b = $("rec");
    b.classList.toggle("on", left !== null);
    b.textContent = left === null ? "● REC 15s" : `● ${Math.ceil(left)}s`;
  }

  setEmpty(text: string | null): void {
    $("empty").hidden = text === null;
    if (text !== null) $("empty-text").textContent = text;
  }

  /** queue an event for the ticker (called during forward playback) */
  tick(e: OrbitEvent): void {
    if (e.kind === "think" || e.kind === "result") return;
    this.pendingTicks.push(e);
    if (this.pendingTicks.length > 8) this.pendingTicks.splice(0, this.pendingTicks.length - 8);
  }

  frame(t: number, now: number, heat: Float32Array): void {
    const model = this.model;
    if (!model) return;
    const dur = Math.max(model.timeline.duration, 1e-6);
    const f = Math.min(1, t / dur);
    $("playhead").style.left = `${f * 100}%`;
    $("played").style.width = `${f * 100}%`;

    // ticker: at most two new lines per frame so fast playback stays readable
    const ticker = $("ticker");
    for (const e of this.pendingTicks.splice(0, 2)) {
      const row = document.createElement("div");
      row.className = "tick";
      const color = e.kind === "error" || e.kind === "delete" ? "#ff4d5e" : this.cb.colorOf(e.agent);
      row.style.setProperty("--c", color);
      const tag = document.createElement("em");
      tag.textContent = KIND_TAG[e.kind] ?? e.kind.toUpperCase();
      row.append(tag, document.createTextNode(e.label ?? e.path));
      ticker.appendChild(row);
      while (ticker.children.length > 6) ticker.firstElementChild!.remove();
    }

    if (now - this.lastStats > 120) {
      this.lastStats = now;
      this.stats(model, t, heat);
    }
    if (model.eventCount !== this.histEvents && now - this.lastHist > 800) {
      this.lastHist = now;
      this.histEvents = model.eventCount;
      this.histogram(model);
    }
  }

  private stats(model: OrbitModel, t: number, heat: Float32Array): void {
    const s = model.timeline.statsAt(t);
    const c = s.events;
    const cur = c > 0 ? model.timeline.events[c - 1] : undefined;
    const first = model.timeline.events[0];
    if (model.mode === "git") {
      const seen = new Set<string>();
      const authors = new Set<string>();
      let alive = 0;
      for (let i = 0; i < c; i++) {
        const e = model.timeline.events[i]!;
        seen.add(e.label?.slice(0, 7) ?? "");
        authors.add(e.agent);
      }
      for (let id = 1; id < model.tree.size; id++) if (!model.tree.nodes[id]!.isDir && model.presence(id, t) > 0.5) alive++;
      $("ctx").textContent = cur?.label ?? "…";
      $("ctx-bar").style.width = `${(c / Math.max(1, model.eventCount)) * 100}%`;
      $("s1").textContent = String(seen.size);
      $("s2").textContent = String(authors.size);
      $("s3").textContent = String(c);
      $("s4").textContent = String(alive);
      $("clock-time").textContent = cur ? new Date(cur.t).toISOString().slice(0, 10) : "----";
      $("clock-elapsed").textContent = cur ? cur.agent : "";
    } else {
      const window = s.context > 200_000 ? 1_000_000 : 200_000;
      $("ctx").textContent = `${fmtTokens(s.context)} / ${fmtTokens(window)}`;
      $("ctx-bar").style.width = `${Math.min(100, (s.context / window) * 100)}%`;
      $("s1").textContent = fmtTokens(s.fresh);
      $("s2").textContent = fmtTokens(s.injected);
      $("s3").textContent = String(s.tools);
      $("s4").textContent = String(model.filesTouched(t));
      $("s5").textContent = String(s.errors);
      if (cur) {
        const d = new Date(cur.t);
        $("clock-time").textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        $("clock-elapsed").textContent = first ? `+${fmtDuration(cur.t - first.t)}` : "";
      } else {
        $("clock-time").textContent = "--:--";
        $("clock-elapsed").textContent = "";
      }
    }

    const hot = model.hotFiles(heat, t, 8);
    const list = $("hot-list");
    const max = Math.max(1e-6, ...hot.map((h) => h.heat));
    const rows = hot.map((h) => {
      const node = model.tree.nodes[h.node]!;
      const li = document.createElement("li");
      const bar = document.createElement("span");
      bar.className = "bar";
      bar.style.width = `${(h.heat / max) * 100}%`;
      li.style.setProperty("--c", groupCss(node.group));
      const name = document.createElement("span");
      name.className = "name";
      // the list truncates from the left with direction:rtl; LRM marks keep "⟨outside⟩/…" in order
      name.textContent = `\u200e${node.path}\u200e`;
      name.title = node.path;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = model.mode === "git" ? `${h.touches}×` : `${h.touches}× · ${fmtTokens(h.tokens)}`;
      li.append(bar, name, meta);
      return li;
    });
    list.replaceChildren(...rows);
  }

  private histogram(model: OrbitModel): void {
    const canvas = $<HTMLCanvasElement>("histogram");
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    const bins = Math.max(1, Math.floor(w / 3));
    const all = new Float32Array(bins);
    const err = new Float32Array(bins);
    const dur = Math.max(model.timeline.duration, 1e-6);
    const { pt, events } = model.timeline;
    for (let i = 0; i < pt.length; i++) {
      const b = Math.min(bins - 1, Math.floor((pt[i]! / dur) * bins));
      const wgt = model.weight[i]!;
      all[b] = all[b]! + wgt;
      if (events[i]!.kind === "error") err[b] = err[b]! + 1;
    }
    const max = Math.max(1e-6, ...all);
    ctx.clearRect(0, 0, w, h);
    for (let b = 0; b < bins; b++) {
      const v = Math.sqrt(all[b]! / max);
      const bh = Math.max(v > 0 ? 1.5 : 0, v * (h - 6));
      ctx.fillStyle = err[b]! > 0 ? "rgba(255,77,94,0.85)" : "rgba(158,240,255,0.42)";
      ctx.fillRect(b * 3, h - bh - 2, 2, bh);
    }
  }
}

const GROUP_CSS = ["#4cc9f0", "#b388ff", "#72efdd", "#ffd166", "#ff8fab", "#a0c4ff", "#f78c6b", "#caffbf", "#ffc6ff", "#9bf6ff", "#fdffb6", "#80ffdb"];
function groupCss(g: number): string {
  return GROUP_CSS[Math.max(0, g) % GROUP_CSS.length]!;
}
