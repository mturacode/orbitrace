/**
 * Browser end-to-end check: the built viewer renders a real WebGL frame for a Claude session and for
 * git history. Needs `pnpm build` first and a local Chrome or Playwright Chromium.
 * Run with `pnpm test:e2e` (sets ORBITRACE_E2E=1).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../src/server.js";
import { SessionSource, GitSource, type Source } from "../src/sources.js";
import { assistant, SESSION_LINES, toolUse } from "./fixtures.js";

const WEB = resolve(import.meta.dirname, "../dist/web");
const SHOTS = process.env.ORBITRACE_SHOTS;

function findChromium(): string | undefined {
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return undefined;
  const dirs = readdirSync(cache).filter((d) => d.startsWith("chromium-")).sort().reverse();
  for (const d of dirs) {
    for (const rel of [
      "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      "chrome-linux/chrome",
      "chrome-linux64/chrome",
    ]) {
      const p = join(cache, d, rel);
      if (existsSync(p)) return p;
    }
  }
  return undefined;
}

async function launch(): Promise<Browser> {
  const args = ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
  try {
    return await chromium.launch({ channel: "chrome", headless: true, args });
  } catch {
    const executablePath = findChromium();
    if (!executablePath) throw new Error("no Chrome or Playwright Chromium found");
    return chromium.launch({ executablePath, headless: true, args });
  }
}

interface Probe {
  mean: number;
  lit: number;
}

async function render(
  browser: Browser,
  source: Source,
  shot: string,
  seekTo?: number,
): Promise<{ probe: Probe; errors: string[]; state: Record<string, unknown>; page: Page }> {
  const srv = await startServer(source, WEB, 0);
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(srv.url);
    await page.waitForFunction(() => window.__orbitrace?.ready && window.__orbitrace.frames > 60, null, { timeout: 20_000 });
    if (seekTo !== undefined) {
      await page.evaluate((f) => window.__orbitrace.seek(f), seekTo);
      await page.keyboard.press("Space");
      await page.waitForTimeout(1500);
    }
    const probe = await page.evaluate(() => window.__orbitrace.probe());
    const state = await page.evaluate(() => {
      const { ready, frames, nodes, events, t, error } = window.__orbitrace;
      return { ready, frames, nodes, events, t, error, hot: document.querySelectorAll("#hot-list li").length, title: document.getElementById("title")?.textContent };
    });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, shot) });
    return { probe, errors, state, page };
  } finally {
    await srv.close();
  }
}

describe.skipIf(!process.env.ORBITRACE_E2E)("viewer in a real browser", () => {
  let browser: Browser;
  let root: string;

  beforeAll(async () => {
    if (!existsSync(join(WEB, "index.html"))) throw new Error("dist/web missing: run `pnpm build` first");
    root = mkdtempSync(join(tmpdir(), "orbitrace-e2e-"));
    browser = await launch();
  });
  afterAll(async () => {
    await browser?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("renders a Claude session and records it: lit scene, no console errors, playable WebM", async () => {
    const repo = join(root, "demo");
    for (const d of ["src", "test"]) mkdirSync(join(repo, d), { recursive: true });
    for (const f of ["src/app.ts", "src/util.ts", "test/app.test.ts", "README.md", "package.json"]) writeFileSync(join(repo, f), "");
    const lines = SESSION_LINES.map((l) => l.replaceAll("/work/demo", repo));
    // a burst of extra reads so the scene has something hot when the probe runs
    for (let i = 0; i < 12; i++) {
      lines.push(assistant(62_000 + i * 900, `mx${i}`, [toolUse(`tx${i}`, "Read", { file_path: `${repo}/src/util.ts` })]).replaceAll("/work/demo", repo));
    }
    const session = join(root, "s.jsonl");
    writeFileSync(session, lines.join("\n") + "\n");

    const source = new SessionSource(session, repo, false);
    const { probe, errors, state, page } = await render(browser, source, "claude.png");
    const download = page.waitForEvent("download", { timeout: 15_000 });
    await page.evaluate(() => window.__orbitrace.record(2));
    const clip = join(root, (await download).suggestedFilename());
    await (await download).saveAs(clip);
    source.close();
    await page.close();

    expect(errors).toEqual([]);
    expect(state.error).toBeNull();
    expect(state.title).toBe("demo");
    expect(clip).toMatch(/orbitrace-demo\.(webm|mp4)$/);
    const video = JSON.parse(
      execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=codec_name,width,height,nb_read_frames", "-of", "json", clip]).toString(),
    ).streams[0];
    expect(video.width).toBe(1600);
    expect(video.height).toBe(900);
    expect(Number(video.nb_read_frames)).toBeGreaterThan(20);
    expect(state.events).toBeGreaterThan(5);
    expect(state.nodes).toBeGreaterThan(5);
    expect(probe.mean).toBeGreaterThan(0.01);
    expect(probe.lit).toBeGreaterThan(0.0005);
  });

  it("stays lit on a large session after seeking (regression: one NaN pixel blacked out the bloomed frame)", async () => {
    const repo = join(root, "big");
    const files: string[] = [];
    for (let d = 0; d < 8; d++) {
      mkdirSync(join(repo, `pkg${d}`, "src"), { recursive: true });
      for (let f = 0; f < 20; f++) {
        const rel = `pkg${d}/src/file${f}.ts`;
        writeFileSync(join(repo, rel), "");
        files.push(rel);
      }
    }
    const tools = ["Read", "Edit", "Grep", "Write"];
    const lines: string[] = [];
    for (let i = 0; i < 600; i++) {
      const tool = tools[i % tools.length]!;
      const file = `${repo}/${files[(i * 37) % files.length]}`;
      const input = tool === "Grep" ? { pattern: "x", path: file } : tool === "Write" ? { file_path: file, content: "y" } : { file_path: file };
      lines.push(assistant(i * 1500, `mb${i}`, [toolUse(`tb${i}`, tool, input)]));
    }
    const session = join(root, "big.jsonl");
    writeFileSync(session, lines.join("\n") + "\n");

    const source = new SessionSource(session, repo, false);
    const { probe, errors, state, page } = await render(browser, source, "big.png", 0.8);
    source.close();
    await page.close();

    expect(errors).toEqual([]);
    expect(state.nodes).toBeGreaterThan(160);
    expect(probe.mean).toBeGreaterThan(0.02);
    expect(probe.lit).toBeGreaterThan(0.002);
  });

  it("renders git history mode", async () => {
    const repo = join(root, "gitrepo");
    mkdirSync(join(repo, "src"), { recursive: true });
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe", env: { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" } });
    git("init", "-q");
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(repo, "src", `m${i}.ts`), `export const v = ${i};\n`);
      writeFileSync(join(repo, "README.md"), `rev ${i}\n`);
      git("add", "-A");
      git("-c", "user.name=Ada", "-c", "user.email=ada@example.invalid", "commit", "-qm", `c${i}`);
    }
    const source = new GitSource(repo, 100);
    const { probe, errors, state, page } = await render(browser, source, "git.png");
    await page.close();

    expect(errors).toEqual([]);
    expect(state.events).toBeGreaterThanOrEqual(12);
    expect(probe.mean).toBeGreaterThan(0.005);
  });
});
