import { OrbitModel, unseenPart } from "../src/core/model.js";
import { Playback } from "../src/core/playback.js";
import { advanceHeat, heatAt } from "../src/core/timeline.js";
import type { AgentInfo, OrbitEvent, Snapshot } from "../src/core/types.js";
import { OrbitScene } from "./graph.js";
import { fmtTokens, Hud } from "./hud.js";
import { Recorder } from "./recorder.js";

interface StreamBatch {
  events: OrbitEvent[];
  agents: AgentInfo[];
  total: number;
}

interface Probe {
  mean: number;
  lit: number;
}

declare global {
  interface Window {
    __orbitrace: {
      ready: boolean;
      frames: number;
      nodes: number;
      events: number;
      t: number;
      error: string | null;
      /** samples the next rendered frame: mean luminance and share of bright pixels (0..1) */
      probe(): Promise<Probe>;
      /** jump to a fraction (0..1) of the timeline and pause */
      seek(fraction: number): void;
      /** the REC button with a custom length, so tests need not wait 15 s */
      record(seconds: number): void;
    };
  }
}

const TAU = { claude: 3.2, git: 2.4, waiting: 3.2 };

const scene = new OrbitScene(document.getElementById("stage")!, document.getElementById("labels")!);
let model: OrbitModel | null = null;
let snapshot: Snapshot | null = null;
let have = 0;
let buffer: StreamBatch[] = [];
let play = new Playback(false);
let heat = new Float32Array(0);
let edit = new Float32Array(0);
let err = new Float32Array(0);
let heatT = -1;
let heatEvents = -1;
let probeWaiters: ((p: Probe) => void)[] = [];

const hud = new Hud({
  seek: (t) => model && play.seek(t, model.timeline.duration),
  togglePlay: () => model && play.togglePlay(model.timeline.duration),
  setSpeed: (s) => play.setSpeed(s),
  goLive: () => model && play.goLive(model.timeline.duration),
  record: () => record(15),
  colorOf: (agent) => scene.cometColor(agent),
});

function record(seconds: number): void {
  if (!model || recorder.recording) return;
  recorder.start(seconds, `orbitrace-${model.title.replace(/[^\w.-]+/g, "_")}`);
}

const recorder = new Recorder(
  scene.canvas,
  () => {
    const m = model!;
    const s = m.timeline.statsAt(play.t);
    const lines =
      m.mode === "git"
        ? [`${s.events} file changes`, `${m.filesTouched(play.t)} files`]
        : [`${fmtTokens(s.context)} context`, `${s.tools} tool calls`, `${m.filesTouched(play.t)} files`];
    return { title: m.title, subtitle: m.subtitle, lines, progress: play.t / Math.max(1e-6, m.timeline.duration) };
  },
  (left) => hud.setRecording(left),
);

window.__orbitrace = {
  ready: false,
  frames: 0,
  nodes: 0,
  events: 0,
  t: 0,
  error: null,
  probe: () => new Promise((resolve) => probeWaiters.push(resolve)),
  seek: (fraction) => {
    if (!model) return;
    play.seek(fraction * model.timeline.duration, model.timeline.duration);
    play.playing = false;
  },
  record: (seconds) => record(seconds),
};

function ingest(batch: StreamBatch): void {
  if (!model) {
    buffer.push(batch);
    return;
  }
  const fresh = unseenPart(have, batch.events, batch.total);
  have = Math.max(have, batch.total);
  if (fresh.length || batch.agents.length) model.append(fresh, batch.agents);
  if (snapshot?.mode === "waiting" && fresh.length) hud.setEmpty(null);
}

async function load(): Promise<void> {
  model = null;
  const res = await fetch("api/snapshot", { cache: "no-store" });
  if (!res.ok) throw new Error(`snapshot: HTTP ${res.status}`);
  const snap = (await res.json()) as Snapshot;
  snapshot = snap;
  const m = new OrbitModel(snap);
  have = snap.events.length;
  play = new Playback(snap.live);
  const dur = m.timeline.duration;
  if (snap.live && snap.mode !== "git" && dur > 0) {
    // open on the live edge, with the last few seconds replayed for context
    play.t = Math.max(0, dur - 6);
    play.follow = true;
  } else {
    play.setSpeed(Playback.autoSpeed(dur));
  }
  if (snap.mode === "waiting") play.follow = true;
  heatT = -1;
  model = m;
  scene.setModel(m);
  hud.setModel(m, snap.live);
  hud.setEmpty(snap.mode === "waiting" ? `waiting for Claude Code in ${snap.subtitle || snap.title}…` : m.eventCount === 0 ? "no events in this session yet" : null);
  const pending = buffer;
  buffer = [];
  for (const b of pending) ingest(b);
}

function connect(): void {
  const es = new EventSource("api/stream");
  es.onmessage = (e) => ingest(JSON.parse(e.data) as StreamBatch);
  es.addEventListener("reset", () => void load().catch(fail));
}

function fail(e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  window.__orbitrace.error = msg;
  hud.setEmpty(`orbitrace: ${msg}`);
}

function updateHeat(m: OrbitModel): void {
  const n = m.tree.size;
  const tau = TAU[m.mode];
  const t = play.t;
  const grown = heat.length !== n;
  if (grown) {
    heat = new Float32Array(n);
    edit = new Float32Array(n);
    err = new Float32Array(n);
  }
  const step = t - heatT;
  // live events can land at or before the playhead; recompute then, too
  const backfill = heatEvents !== m.eventCount && m.timeline.pt[heatEvents] !== undefined && m.timeline.pt[heatEvents]! <= heatT;
  if (grown || heatT < 0 || step < 0 || step > 2 || backfill) {
    heatAt(m.timeline.pt, m.nodeOf, m.weight, t, tau, heat);
    heatAt(m.timeline.pt, m.nodeOf, m.editWeight, t, tau * 1.6, edit);
    heatAt(m.timeline.pt, m.nodeOf, m.errWeight, t, tau * 1.3, err);
    if (step < 0 || step > 2) scene.clearPulses();
  } else if (step > 0) {
    advanceHeat(m.timeline.pt, m.nodeOf, m.weight, heatT, t, tau, heat, (i) => {
      const e = m.timeline.events[i]!;
      scene.pulse(m.nodeOf[i]!, e.kind, e.agent);
      hud.tick(e);
    });
    advanceHeat(m.timeline.pt, m.nodeOf, m.editWeight, heatT, t, tau * 1.6, edit);
    advanceHeat(m.timeline.pt, m.nodeOf, m.errWeight, heatT, t, tau * 1.3, err);
  }
  heatT = t;
  heatEvents = m.eventCount;
}

const probeCanvas = document.createElement("canvas");
probeCanvas.width = 96;
probeCanvas.height = 54;

function runProbe(): void {
  const ctx = probeCanvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(scene.canvas, 0, 0, 96, 54);
  const px = ctx.getImageData(0, 0, 96, 54).data;
  let sum = 0;
  let lit = 0;
  for (let i = 0; i < px.length; i += 4) {
    const l = (0.2126 * px[i]! + 0.7152 * px[i + 1]! + 0.0722 * px[i + 2]!) / 255;
    sum += l;
    if (l > 0.35) lit++;
  }
  const p = { mean: sum / (px.length / 4), lit: lit / (px.length / 4) };
  for (const w of probeWaiters.splice(0)) w(p);
}

let last = performance.now();
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const m = model;
  if (!m) return;
  play.advance(dt, m.timeline.duration);
  updateHeat(m);
  scene.frame(dt, { t: play.t, heat, edit, err });
  recorder.capture(now);
  if (probeWaiters.length) runProbe();
  hud.setState(play.playing, play.speed, play.follow);
  hud.frame(play.t, now, heat);
  const o = window.__orbitrace;
  o.frames++;
  o.nodes = m.tree.size;
  o.events = m.eventCount;
  o.t = play.t;
  if (o.frames > 3) o.ready = true;
}

connect();
load()
  .then(() => requestAnimationFrame(frame))
  .catch(fail);
