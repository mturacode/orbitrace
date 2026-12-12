export interface OverlayInfo {
  title: string;
  subtitle: string;
  lines: string[];
  progress: number;
}

/**
 * Records the WebGL canvas plus a branded overlay into a WebM clip. `capture()` must run right
 * after the frame renders (same task), so the drawing buffer is still valid.
 */
export class Recorder {
  private comp: HTMLCanvasElement | null = null;
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private endsAt = 0;

  constructor(
    private readonly source: HTMLCanvasElement,
    private readonly overlay: () => OverlayInfo,
    private readonly onState: (secondsLeft: number | null) => void,
  ) {}

  get recording(): boolean {
    return this.rec !== null;
  }

  start(seconds = 15, filename = "orbitrace"): void {
    if (this.rec || typeof MediaRecorder === "undefined") return;
    const scale = Math.min(1, 1920 / this.source.width);
    const comp = document.createElement("canvas");
    comp.width = Math.round((this.source.width * scale) / 2) * 2;
    comp.height = Math.round((this.source.height * scale) / 2) * 2;
    this.comp = comp;
    const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(comp.captureStream(60), { mimeType: mime, videoBitsPerSecond: 12_000_000 });
    this.chunks = [];
    rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    rec.onstop = () => {
      const blob = new Blob(this.chunks, { type: rec.mimeType });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${filename}.${rec.mimeType.includes("mp4") ? "mp4" : "webm"}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      this.rec = null;
      this.comp = null;
      this.onState(null);
    };
    this.endsAt = performance.now() + seconds * 1000;
    rec.start(250);
    this.rec = rec;
    this.onState(seconds);
  }

  capture(now: number): void {
    const comp = this.comp;
    const rec = this.rec;
    if (!comp || !rec || rec.state !== "recording") return;
    const left = (this.endsAt - now) / 1000;
    if (left <= 0) {
      rec.stop();
      return;
    }
    this.onState(left);
    const ctx = comp.getContext("2d")!;
    const W = comp.width;
    const H = comp.height;
    ctx.drawImage(this.source, 0, 0, W, H);
    const info = this.overlay();
    const u = H / 1080;

    ctx.fillStyle = "rgba(3,4,10,0.55)";
    ctx.fillRect(0, H - 150 * u, W, 150 * u);
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#dfe8ff";
    ctx.font = `650 ${46 * u}px ui-sans-serif, -apple-system, system-ui, sans-serif`;
    ctx.fillText(info.title, 48 * u, H - 80 * u);
    ctx.fillStyle = "#7d8aa8";
    ctx.font = `${22 * u}px ui-monospace, Menlo, monospace`;
    ctx.fillText(info.subtitle, 48 * u, H - 44 * u);

    ctx.textAlign = "right";
    ctx.fillStyle = "#dfe8ff";
    ctx.font = `600 ${26 * u}px ui-monospace, Menlo, monospace`;
    info.lines.forEach((l, i) => ctx.fillText(l, W - 48 * u, 70 * u + i * 38 * u));

    ctx.fillStyle = "#9ef0ff";
    ctx.font = `600 ${24 * u}px ui-monospace, Menlo, monospace`;
    ctx.fillText("◉ orbitrace", W - 48 * u, H - 58 * u);
    ctx.textAlign = "left";

    ctx.fillStyle = "rgba(158,240,255,0.18)";
    ctx.fillRect(0, H - 4 * u, W, 4 * u);
    ctx.fillStyle = "#9ef0ff";
    ctx.fillRect(0, H - 4 * u, W * info.progress, 4 * u);
  }
}
