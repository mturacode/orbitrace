// Renders docs/hero.jpg from a SYNTHETIC repo and session: no real session data ever goes into the README.
// Usage: pnpm build && node scripts/hero.mjs [out.jpg] [--seek 0.62]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { startServer } = await import(join(ROOT, "dist/server.js"));
const { SessionSource } = await import(join(ROOT, "dist/sources.js"));

const args = process.argv.slice(2);
const out = resolve(args.find((a) => !a.startsWith("--") && !/^\d/.test(a)) ?? join(ROOT, "docs/hero.jpg"));
const seekIdx = args.indexOf("--seek");
const seek = seekIdx >= 0 ? Number(args[seekIdx + 1]) : 0.62;

// mulberry32: the same picture on every run
let seed = 0x0b17ace;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

/** A plausible monorepo: two apps, three packages, docs, infra. */
function repoTree() {
  const files = ["README.md", "package.json", "pnpm-workspace.yaml", "tsconfig.json", ".github/workflows/ci.yml"];
  const words = ["auth", "billing", "cart", "search", "orders", "users", "catalog", "session", "invoice", "webhook", "queue", "cache", "events", "pricing", "inventory", "audit"];
  const kinds = ["service", "routes", "schema", "handler", "store", "client", "utils", "types"];
  for (const app of ["apps/api", "apps/web"]) {
    files.push(`${app}/package.json`, `${app}/tsconfig.json`);
    for (const w of words) {
      const dir = app === "apps/web" ? `${app}/src/features/${w}` : `${app}/src/modules/${w}`;
      const n = 3 + Math.floor(rand() * 4);
      for (let i = 0; i < n; i++) files.push(`${dir}/${w}.${kinds[(i + w.length) % kinds.length]}.ts`);
      files.push(`${app}/test/${w}.test.ts`);
    }
  }
  for (const pkg of ["packages/ui", "packages/db", "packages/config"]) {
    files.push(`${pkg}/package.json`, `${pkg}/src/index.ts`);
    for (let i = 0; i < 14; i++) files.push(`${pkg}/src/${pick(words)}-${pick(kinds)}-${i}.ts`);
  }
  for (let i = 0; i < 24; i++) files.push(`packages/db/migrations/${String(i + 1).padStart(4, "0")}_${pick(words)}.sql`);
  for (const d of ["architecture", "runbooks", "adr"]) for (let i = 0; i < 6; i++) files.push(`docs/${d}/${pick(words)}-${i}.md`);
  for (const f of ["terraform/main.tf", "terraform/variables.tf", "docker/Dockerfile.api", "docker/Dockerfile.web"]) files.push(f);
  return [...new Set(files)];
}

const t0 = Date.parse("2026-12-12T09:00:00.000Z");
const at = (ms) => new Date(t0 + ms).toISOString();

/** One agent's synthetic log: bursts of reads/greps around a focus area, edits, test runs that sometimes fail. */
function agentLog(cwd, files, opts) {
  const lines = [];
  let t = opts.start;
  let msg = 0;
  let ctx = 18_000;
  const focusDirs = [...new Set(files.map((f) => f.split("/").slice(0, -1).join("/")))].filter((d) => d.split("/").length >= 3);
  const say = (blocks, gap) => {
    t += gap;
    ctx = Math.min(190_000, ctx + 600 + Math.floor(rand() * 2400));
    const usage = { input_tokens: 8, cache_creation_input_tokens: 400 + Math.floor(rand() * 1600), cache_read_input_tokens: ctx, output_tokens: 60 + Math.floor(rand() * 500) };
    lines.push(JSON.stringify({ type: "assistant", timestamp: at(t), cwd, gitBranch: "feat/checkout-v2", sessionId: opts.session, message: { id: `${opts.id}-m${msg++}`, model: "claude-opus-5-5", role: "assistant", content: blocks, usage } }));
  };
  const reply = (id, size, isError, gap) => {
    t += gap;
    lines.push(JSON.stringify({ type: "user", timestamp: at(t), cwd, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x".repeat(size), is_error: isError }] } }));
  };
  let call = 0;
  for (let burst = 0; burst < opts.bursts; burst++) {
    const dir = pick(focusDirs);
    const local = files.filter((f) => f.startsWith(dir + "/"));
    const steps = 4 + Math.floor(rand() * 8);
    for (let s = 0; s < steps; s++) {
      const id = `${opts.id}-t${call++}`;
      const r = rand();
      const f = rand() < 0.8 && local.length ? pick(local) : pick(files);
      if (r < 0.42) {
        say([{ type: "tool_use", id, name: "Read", input: { file_path: `${cwd}/${f}` } }], 900 + rand() * 4000);
        reply(id, 1500 + Math.floor(rand() * 9000), false, 200);
      } else if (r < 0.6) {
        say([{ type: "tool_use", id, name: "Grep", input: { pattern: pick(["TODO", "export", "price", "session"]), path: `${cwd}/${dir}` } }], 700 + rand() * 2500);
        reply(id, 400 + Math.floor(rand() * 3000), false, 150);
      } else if (r < 0.82) {
        say([{ type: "tool_use", id, name: "Edit", input: { file_path: `${cwd}/${f}`, old_string: "a", new_string: "b" } }], 2000 + rand() * 6000);
        reply(id, 80, false, 150);
      } else {
        const test = pick(files.filter((x) => x.includes("/test/")));
        say([{ type: "tool_use", id, name: "Bash", input: { command: `pnpm vitest run ${test}`, description: "Run tests" } }], 1500 + rand() * 3000);
        reply(id, 600 + Math.floor(rand() * 5000), rand() < opts.failRate, 3000 + rand() * 9000);
      }
    }
    t += 4000 + rand() * 20_000;
  }
  return lines;
}

const work = mkdtempSync(join(tmpdir(), "orbitrace-hero-"));
try {
  const repo = join(work, "acme-shop");
  const files = repoTree();
  for (const f of files) {
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    writeFileSync(join(repo, f), "");
  }
  const sessDir = join(work, "sessions");
  const session = join(sessDir, "5e55-hero.jsonl");
  mkdirSync(join(sessDir, "5e55-hero", "subagents"), { recursive: true });
  writeFileSync(session, agentLog(repo, files, { id: "main", session: "5e55hero-0001", start: 0, bursts: 22, failRate: 0.35 }).join("\n") + "\n");
  for (const [i, start] of [[1, 180_000], [2, 260_000], [3, 420_000]]) {
    const log = agentLog(repo, files, { id: `sub${i}`, session: "5e55hero-0001", start, bursts: 7, failRate: 0.2 });
    writeFileSync(join(sessDir, "5e55-hero", "subagents", `agent-${i}.jsonl`), log.join("\n") + "\n");
  }

  const source = new SessionSource(session, repo, false);
  const srv = await startServer(source, join(ROOT, "dist/web"), 0);
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.__orbitrace?.ready && window.__orbitrace.frames > 60, null, { timeout: 30_000 });
    await page.evaluate((f) => window.__orbitrace.seek(f), seek);
    await page.keyboard.press("Space");
    await page.keyboard.press("2");
    await page.waitForTimeout(2600);
    await page.mouse.move(1599, 1);
    mkdirSync(dirname(out), { recursive: true });
    await page.screenshot({ path: out, type: "jpeg", quality: 86 });
    const s = await page.evaluate(() => ({ nodes: window.__orbitrace.nodes, events: window.__orbitrace.events }));
    if (errors.length) throw new Error(`page errors: ${errors.join("; ")}`);
    process.stdout.write(`${out}  (${s.nodes} nodes, ${s.events} events, ${files.length} files)\n`);
  } finally {
    await browser.close();
    await srv.close();
    source.close();
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
