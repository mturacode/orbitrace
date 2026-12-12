import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { computeLayout } from "../src/core/layout.js";
import type { AgentTrack, OrbitModel } from "../src/core/model.js";

const GROUP_COLORS = ["#4cc9f0", "#b388ff", "#72efdd", "#ffd166", "#ff8fab", "#a0c4ff", "#f78c6b", "#caffbf", "#ffc6ff", "#9bf6ff", "#fdffb6", "#80ffdb"];
export const AGENT_COLORS = ["#9ef0ff", "#ffd166", "#ff8fab", "#b388ff", "#72efdd", "#f78c6b", "#caffbf", "#a0c4ff"];
const GOLD = new THREE.Color("#ffb347");
const RED = new THREE.Color("#ff2d48");
const TRAIL = 48;

export interface HeatFrame {
  t: number;
  heat: Float32Array;
  edit: Float32Array;
  err: Float32Array;
}

interface Comet {
  track: AgentTrack;
  color: THREE.Color;
  head: THREE.Mesh;
  trail: THREE.Line;
  history: Float32Array;
  filled: number;
  pos: THREE.Vector3;
  alpha: number;
  /** event the current flight is heading to, and where that flight started */
  flightEvent: number;
  from: THREE.Vector3;
}

/** The 3D scene: file nodes, tree edges, agent comets, event pulses, starfield and HTML labels. */
export class OrbitScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly world = new THREE.Group();

  private model: OrbitModel | null = null;
  private layoutVersion = -1;
  private nodes: THREE.InstancedMesh | null = null;
  private capacity = 0;
  private edges: THREE.LineSegments | null = null;
  private current: Float32Array = new Float32Array(0);
  private target: Float32Array = new Float32Array(0);
  private base: Float32Array = new Float32Array(0);
  private radius = 40;
  private comets = new Map<string, Comet>();
  private readonly pulses: Pulses;
  private readonly labels: Labels;
  private lastInteraction = -1e9;
  private fitDistance = 120;
  private clock = 0;

  constructor(container: HTMLElement, labelRoot: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.canvas = this.renderer.domElement;
    container.appendChild(this.canvas);

    this.scene.background = new THREE.Color("#03040a");
    this.scene.add(this.world);
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 6000);
    this.camera.position.set(0, 40, 140);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.45;
    this.controls.addEventListener("start", () => {
      this.lastInteraction = Infinity;
      this.controls.autoRotate = false;
    });
    this.controls.addEventListener("end", () => (this.lastInteraction = this.clock));

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 1.05, 0.55, 0.62);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.scene.add(makeStars());
    this.pulses = new Pulses();
    this.world.add(this.pulses.points);
    this.labels = new Labels(labelRoot);
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  setModel(model: OrbitModel): void {
    this.model = model;
    this.layoutVersion = -1;
    this.current = new Float32Array(0);
    for (const c of this.comets.values()) {
      this.world.remove(c.head, c.trail);
      c.head.geometry.dispose();
      c.trail.geometry.dispose();
    }
    this.comets.clear();
    this.pulses.clear();
    this.relayout();
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  clearPulses(): void {
    this.pulses.clear();
    for (const c of this.comets.values()) c.filled = 0;
  }

  /** a ring at a node; errors are bigger and red */
  pulse(node: number, kind: string, agentId: string): void {
    if (!this.model || node < 0 || node * 3 + 2 >= this.current.length) return;
    const c = this.comets.get(agentId)?.color ?? new THREE.Color(AGENT_COLORS[0]);
    const err = kind === "error" || kind === "delete";
    const color = err ? RED : kind === "edit" || kind === "write" || kind === "add" ? GOLD : c;
    const p = this.current;
    this.pulses.spawn(p[node * 3]!, p[node * 3 + 1]!, p[node * 3 + 2]!, color, this.clock, err ? 1.4 : 0.9, err ? 26 : kind === "result" ? 7 : 14);
  }

  frame(dt: number, h: HeatFrame): void {
    this.clock += dt;
    const model = this.model;
    if (!model) return;
    if (model.version !== this.layoutVersion) this.relayout();
    const n = model.tree.size;

    // ease nodes toward their layout slot (new files fly out of their parent)
    const k = 1 - Math.exp(-dt * 3.2);
    for (let i = 0; i < n * 3; i++) this.current[i] = this.current[i]! + (this.target[i]! - this.current[i]!) * k;

    this.updateNodes(model, h);
    this.updateEdges(model, h);
    this.updateComets(model, h.t, dt);
    this.pulses.update(this.clock);

    if (this.lastInteraction !== Infinity && this.clock - this.lastInteraction > 4) this.controls.autoRotate = true;
    if (this.lastInteraction < 0) {
      // keep the camera framing the graph until the user grabs it
      const d = this.camera.position.length();
      const want = this.fitDistance;
      if (Math.abs(d - want) > 0.5) this.camera.position.multiplyScalar(1 + ((want - d) / d) * (1 - Math.exp(-dt * 2)));
    }
    this.controls.update(dt);
    this.composer.render(dt);
    this.labels.update(model, this.camera, this.current, h, this.comets, this.canvas);
  }

  private relayout(): void {
    const model = this.model!;
    this.layoutVersion = model.version;
    const n = model.tree.size;
    const target = computeLayout(model.tree);
    const prev = this.current;
    const current = new Float32Array(n * 3);
    current.set(prev.subarray(0, Math.min(prev.length, n * 3)));
    for (let id = prev.length / 3; id < n; id++) {
      // start a new node at its parent's current position
      const p = Math.max(0, model.tree.nodes[id]!.parent);
      const src = p < prev.length / 3 ? prev : prev.length === 0 ? target : current;
      for (let c = 0; c < 3; c++) current[id * 3 + c] = prev.length === 0 ? target[id * 3 + c]! * 0.15 : src[p * 3 + c]!;
    }
    this.current = current;
    this.target = target;

    let r = 1;
    for (let i = 0; i < n; i++) r = Math.max(r, Math.hypot(target[i * 3]!, target[i * 3 + 1]!, target[i * 3 + 2]!));
    this.radius = r;
    this.fitDistance = r * 2.7 + 12;
    this.camera.far = Math.max(6000, r * 20);
    this.camera.updateProjectionMatrix();

    this.base = new Float32Array(n * 3);
    const tmp = new THREE.Color();
    for (let id = 0; id < n; id++) {
      const node = model.tree.nodes[id]!;
      if (id === 0) tmp.set("#e8f6ff");
      else tmp.set(GROUP_COLORS[node.group % GROUP_COLORS.length]!);
      // a little per-file variation inside a group
      tmp.offsetHSL(((node.name.length * 37) % 11) / 400 - 0.0125, 0, 0);
      this.base[id * 3] = tmp.r;
      this.base[id * 3 + 1] = tmp.g;
      this.base[id * 3 + 2] = tmp.b;
    }

    if (!this.nodes || n > this.capacity) {
      if (this.nodes) {
        this.world.remove(this.nodes);
        this.nodes.geometry.dispose();
        (this.nodes.material as THREE.Material).dispose();
      }
      this.capacity = Math.max(64, Math.ceil(n * 1.6));
      const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: 0xffffff }), this.capacity);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 3), 3);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      this.nodes = mesh;
      this.world.add(mesh);
    }
    this.nodes.count = n;

    if (this.edges) {
      this.world.remove(this.edges);
      this.edges.geometry.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(Math.max(1, n - 1) * 6), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(Math.max(1, n - 1) * 6), 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.edges = new THREE.LineSegments(geo, mat);
    this.edges.frustumCulled = false;
    this.world.add(this.edges);
  }

  private updateNodes(model: OrbitModel, h: HeatFrame): void {
    const mesh = this.nodes!;
    const m = mesh.instanceMatrix.array as Float32Array;
    const col = mesh.instanceColor!.array as Float32Array;
    const n = model.tree.size;
    const throb = 0.72 + 0.28 * Math.sin(this.clock * 9);
    const nodes = model.tree.nodes;
    for (let id = 0; id < n; id++) {
      const node = nodes[id]!;
      const pres = model.presence(id, h.t);
      const glow = 1 - Math.exp(-(h.heat[id] ?? 0) * 0.9);
      const ed = 1 - Math.exp(-(h.edit[id] ?? 0) * 0.8);
      const er = 1 - Math.exp(-(h.err[id] ?? 0) * 1.1);
      const baseSize = id === 0 ? 1.7 : node.isDir ? 0.62 : 0.5;
      const s = baseSize * pres * (1 + 1.25 * glow + 0.9 * er);
      const o = id * 16;
      m[o] = s; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
      m[o + 4] = 0; m[o + 5] = s; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = s; m[o + 11] = 0;
      m[o + 12] = this.current[id * 3]!; m[o + 13] = this.current[id * 3 + 1]!; m[o + 14] = this.current[id * 3 + 2]!; m[o + 15] = 1;
      const dim = id === 0 ? 1.2 : node.isDir ? 0.3 : 0.42;
      const white = glow * glow * glow * 1.4;
      for (let c = 0; c < 3; c++) {
        const b = this.base[id * 3 + c]!;
        const gold = c === 0 ? GOLD.r : c === 1 ? GOLD.g : GOLD.b;
        const red = c === 0 ? RED.r : c === 1 ? RED.g : RED.b;
        col[id * 3 + c] = b * dim + b * glow * 2.6 + white + gold * ed * 1.35 + red * er * 4.2 * throb;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.needsUpdate = true;
  }

  private updateEdges(model: OrbitModel, h: HeatFrame): void {
    const geo = this.edges!.geometry;
    const pos = geo.getAttribute("position").array as Float32Array;
    const col = geo.getAttribute("color").array as Float32Array;
    const n = model.tree.size;
    const nodes = model.tree.nodes;
    for (let id = 1; id < n; id++) {
      const p = nodes[id]!.parent;
      const o = (id - 1) * 6;
      for (let c = 0; c < 3; c++) {
        pos[o + c] = this.current[p * 3 + c]!;
        pos[o + 3 + c] = this.current[id * 3 + c]!;
      }
      const pres = Math.min(model.presence(id, h.t), model.presence(p, h.t));
      const glow = 1 - Math.exp(-(h.heat[id] ?? 0) * 0.9);
      const a = pres * (0.1 + glow * 0.9);
      for (let c = 0; c < 3; c++) {
        const b = this.base[id * 3 + c]!;
        col[o + c] = b * a * 0.55;
        col[o + 3 + c] = b * a;
      }
    }
    geo.setDrawRange(0, Math.max(0, n - 1) * 2);
    geo.getAttribute("position").needsUpdate = true;
    geo.getAttribute("color").needsUpdate = true;
  }

  private updateComets(model: OrbitModel, t: number, dt: number): void {
    const idle = model.mode === "git" ? 2.5 : 45;
    for (const track of model.agents.values()) {
      let comet = this.comets.get(track.id);
      if (!comet) {
        comet = this.makeComet(track);
        this.comets.set(track.id, comet);
      }
      const { node, event } = model.agentNodeAt(track, t);
      const want = new THREE.Vector3();
      let active = false;
      if (node >= 0) {
        // each flight starts where the comet is now, so rapid events never make the target jump
        if (comet.flightEvent !== event) {
          comet.flightEvent = event;
          comet.from.copy(comet.filled === 0 ? this.vec(node) : comet.pos);
        }
        const since = t - model.timeline.pt[event]!;
        const prog = smooth(Math.min(1, Math.max(0, since) / 0.32));
        const a = comet.from;
        const b = this.vec(node);
        // hover target: a small orbit around the file
        const orbit = 1.6 + 0.4 * track.index;
        const ang = this.clock * (2.2 + track.index * 0.37) + track.index * 1.7;
        b.x += Math.cos(ang) * orbit;
        b.y += Math.sin(ang * 0.7) * orbit * 0.5;
        b.z += Math.sin(ang) * orbit;
        want.lerpVectors(a, b, prog);
        // arc outward between files so the flight reads as a jump, not a slide
        const lift = Math.sin(Math.PI * prog) * a.distanceTo(b) * 0.22;
        if (want.lengthSq() > 1e-6) want.addScaledVector(want.clone().normalize(), lift);
        active = since < idle || (model.mode !== "git" && track.index === 0);
      }
      const teleport = comet.filled === 0 || comet.pos.distanceTo(want) > this.radius * 1.5;
      if (teleport) comet.pos.copy(want);
      else comet.pos.lerp(want, 1 - Math.exp(-dt * 14));
      comet.alpha += ((active ? 1 : 0) - comet.alpha) * (1 - Math.exp(-dt * 4));
      comet.head.position.copy(comet.pos);
      comet.head.scale.setScalar(0.9 + 0.25 * Math.sin(this.clock * 6 + track.index));
      (comet.head.material as THREE.MeshBasicMaterial).color.copy(comet.color).multiplyScalar(5 * comet.alpha);
      comet.head.visible = comet.alpha > 0.02;
      comet.trail.visible = comet.head.visible;

      // trail: shift history, newest first
      const hist = comet.history;
      if (teleport) {
        for (let i = 0; i < TRAIL; i++) comet.pos.toArray(hist, i * 3);
        comet.filled = TRAIL;
      } else {
        hist.copyWithin(3, 0, (TRAIL - 1) * 3);
        comet.pos.toArray(hist, 0);
      }
      const geo = comet.trail.geometry;
      (geo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      const tc = geo.getAttribute("color").array as Float32Array;
      for (let i = 0; i < TRAIL; i++) {
        const f = Math.pow(1 - i / TRAIL, 1.6) * 2.2 * comet.alpha;
        tc[i * 3] = comet.color.r * f;
        tc[i * 3 + 1] = comet.color.g * f;
        tc[i * 3 + 2] = comet.color.b * f;
      }
      geo.getAttribute("color").needsUpdate = true;
    }
  }

  cometColor(agentId: string): string {
    const c = this.comets.get(agentId)?.color;
    return c ? `#${c.getHexString()}` : AGENT_COLORS[0]!;
  }

  private makeComet(track: AgentTrack): Comet {
    const color = new THREE.Color(AGENT_COLORS[track.index % AGENT_COLORS.length]!);
    if (track.index >= AGENT_COLORS.length) color.offsetHSL((track.index * 0.618) % 1, 0, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.75, 16, 12), new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(5) }));
    const history = new Float32Array(TRAIL * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(history, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const trail = new THREE.Line(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    trail.frustumCulled = false;
    head.frustumCulled = false;
    this.world.add(head, trail);
    return { track, color, head, trail, history, filled: 0, pos: new THREE.Vector3(), alpha: 0, flightEvent: -1, from: new THREE.Vector3() };
  }

  private vec(id: number): THREE.Vector3 {
    return new THREE.Vector3(this.current[id * 3] ?? 0, this.current[id * 3 + 1] ?? 0, this.current[id * 3 + 2] ?? 0);
  }
}

function smooth(x: number): number {
  return x * x * (3 - 2 * x);
}

function makeStars(): THREE.Points {
  const n = 2600;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) {
    const z = rnd() * 2 - 1;
    const th = rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    const d = 1400 + rnd() * 1400;
    pos.set([r * Math.cos(th) * d, z * d, r * Math.sin(th) * d], i * 3);
    const b = 0.25 + Math.pow(rnd(), 6) * 1.4;
    const tint = rnd();
    col.set([b * (tint > 0.8 ? 1 : 0.8), b * 0.9, b * (tint < 0.3 ? 1 : 0.85)], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false }));
}

/** Ring buffer of expanding rings, animated in a shader from their birth time. */
class Pulses {
  readonly points: THREE.Points;
  private readonly cap = 768;
  private next = 0;
  private readonly mat: THREE.ShaderMaterial;

  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(this.cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("birth", new THREE.BufferAttribute(new Float32Array(this.cap).fill(-1e6), 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("life", new THREE.BufferAttribute(new Float32Array(this.cap).fill(1), 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("size", new THREE.BufferAttribute(new Float32Array(this.cap), 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uScale: { value: window.innerHeight / 2 } },
      vertexShader: /* glsl */ `
        attribute float birth; attribute float life; attribute float size; attribute vec3 color;
        uniform float uTime; uniform float uScale;
        varying vec3 vColor; varying float vAge;
        void main() {
          float age = (uTime - birth) / max(life, 1e-3);
          vAge = age; vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = (age < 0.0 || age > 1.0) ? 0.0 : size * (0.25 + 1.75 * sqrt(age)) * uScale / -mv.z;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor; varying float vAge;
        void main() {
          // some drivers still rasterize size-0 points; never let a dead pulse reach pow() (NaN feeds bloom)
          if (vAge < 0.0 || vAge > 1.0) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          if (d > 1.0) discard;
          float ring = smoothstep(0.62, 0.86, d) * (1.0 - smoothstep(0.86, 1.0, d));
          float core = exp(-d * d * 10.0) * (1.0 - vAge);
          float a = (ring * 1.6 + core) * pow(max(0.0, 1.0 - vAge), 1.4);
          gl_FragColor = vec4(vColor * a * 3.0, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
  }

  spawn(x: number, y: number, z: number, c: THREE.Color, now: number, life: number, size: number): void {
    const g = this.points.geometry;
    const i = this.next;
    this.next = (this.next + 1) % this.cap;
    (g.getAttribute("position").array as Float32Array).set([x, y, z], i * 3);
    (g.getAttribute("color").array as Float32Array).set([c.r, c.g, c.b], i * 3);
    (g.getAttribute("birth").array as Float32Array)[i] = now;
    (g.getAttribute("life").array as Float32Array)[i] = life;
    (g.getAttribute("size").array as Float32Array)[i] = size;
    for (const name of ["position", "color", "birth", "life", "size"]) g.getAttribute(name).needsUpdate = true;
  }

  clear(): void {
    const b = this.points.geometry.getAttribute("birth");
    (b.array as Float32Array).fill(-1e6);
    b.needsUpdate = true;
  }

  update(now: number): void {
    this.mat.uniforms.uTime!.value = now;
    this.mat.uniforms.uScale!.value = window.innerHeight / 2;
  }
}

/** HTML labels for the hottest files, the top-level folders and the agents. */
class Labels {
  private readonly pool: HTMLDivElement[] = [];
  private readonly v = new THREE.Vector3();
  constructor(private readonly root: HTMLElement) {}

  update(model: OrbitModel, camera: THREE.Camera, pos: Float32Array, h: HeatFrame, comets: Map<string, Comet>, canvas: HTMLCanvasElement): void {
    const items: { x: number; y: number; z: number; text: string; cls: string; color?: string }[] = [];
    const nodes = model.tree.nodes;
    // hottest files
    const hot: number[] = [];
    for (let id = 1; id < nodes.length; id++) if (!nodes[id]!.isDir && (h.heat[id] ?? 0) > 0.35) hot.push(id);
    hot.sort((a, b) => h.heat[b]! - h.heat[a]!);
    for (const id of hot.slice(0, 7)) items.push({ x: pos[id * 3]!, y: pos[id * 3 + 1]!, z: pos[id * 3 + 2]!, text: nodes[id]!.name, cls: "lbl" });
    // top-level folders
    let dirs = 0;
    for (const id of nodes[0]!.children) {
      const nd = nodes[id]!;
      if (!nd.isDir || dirs >= 14 || model.presence(id, h.t) < 0.5) continue;
      dirs++;
      items.push({ x: pos[id * 3]! * 1.08, y: pos[id * 3 + 1]! * 1.08, z: pos[id * 3 + 2]! * 1.08, text: `${nd.name}/`, cls: "lbl dir" });
    }
    if (model.agents.size > 1) {
      for (const c of comets.values()) {
        if (c.alpha < 0.3) continue;
        items.push({ x: c.pos.x, y: c.pos.y, z: c.pos.z, text: c.track.label, cls: "lbl agent", color: `#${c.color.getHexString()}` });
      }
    }

    const w = canvas.clientWidth;
    const hh = canvas.clientHeight;
    let used = 0;
    for (const it of items) {
      this.v.set(it.x, it.y, it.z).project(camera);
      if (this.v.z > 1 || Math.abs(this.v.x) > 1.1 || Math.abs(this.v.y) > 1.1) continue;
      let el = this.pool[used];
      if (!el) {
        el = document.createElement("div");
        this.root.appendChild(el);
        this.pool.push(el);
      }
      used++;
      if (el.textContent !== it.text) el.textContent = it.text;
      if (el.className !== it.cls) el.className = it.cls;
      if (it.color) el.style.setProperty("--c", it.color);
      el.style.display = "";
      el.style.left = `${((this.v.x + 1) / 2) * w}px`;
      el.style.top = `${((1 - this.v.y) / 2) * hh}px`;
    }
    for (let i = used; i < this.pool.length; i++) this.pool[i]!.style.display = "none";
  }
}
