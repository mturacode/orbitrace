# orbitrace

Watch your coding agent orbit your codebase.

![orbitrace replaying a synthetic session: a main agent and three subagents working across a monorepo](docs/hero.jpg)

<sub>A synthetic session over a made-up monorepo, rendered by <code>scripts/hero.mjs</code>. No real session data is in this repo.</sub>

orbitrace opens a 60 FPS WebGL view of your repo in the browser. Every file and folder is a node in a radial 3D tree. While Claude Code or Codex CLI works, a comet flies to each file it reads, greps or edits. Edits glow gold, failed tool calls pulse red, and the header shows the context window filling up. A scrubber lets you rewind the whole session. `--git` replays your commit history the same way, and the `REC` button saves a 15 second WebM clip you can post as is.

```bash
npx orbitrace                 # latest Claude Code or Codex session for this folder, live
npx orbitrace -- claude       # start an agent and watch it from its first move
npx orbitrace -- codex        # same, for Codex CLI
npx orbitrace --git 300       # replay the last 300 commits
```

There are no runtime dependencies, no accounts and no network calls. It reads files that are already on your disk and serves the viewer on `127.0.0.1`.

> **Not on npm yet.** Until the first release, run it from a clone (Node 20 or newer, any browser with WebGL2):
>
> ```bash
> git clone https://github.com/mturacode/orbitrace && cd orbitrace
> pnpm install && pnpm build
> node dist/cli.js --cwd /path/to/your/repo     # or: pnpm link --global, then `orbitrace` anywhere
> ```

## Why

A coding agent's transcript is thousands of lines of JSON. The questions you actually have are spatial: which part of the repo is it in, is it circling the same three files, did the test it just ran fail, how full is its context. orbitrace answers those at a glance, live or after the fact, and the 15 second clip is the easiest way to show someone else what a session looked like.

## What you see

- **Nodes** are files and folders. A node's size grows with how often it was touched. Folders sit on inner rings and files on the outer ones. Paths outside the repo are grouped under `⟨outside⟩`.
- **Comets** are agents. The main session is cyan. Each subagent gets its own colour, and its trail shows its recent path.
- **Heat** decays over a few seconds of replay time. A file that is read over and over stays hot. Edits are gold and errors are red.
- **Header stats:** the context window (input plus cache tokens of the latest turn) and fresh tokens (input, cache creation and output, deduplicated per message). It also counts tool output, tool calls, files touched and errors.
- **Hot files** lists the hottest files right now. The `≈ est.` column is the size of tool output attributed to each file, shown in tokens (characters divided by 4). Both agents log tokens per model call, not per file, so this number is an estimate and is labelled as one.
- **Timeline:** a histogram of activity, with red ticks for errors. Idle gaps are compressed, so a session with a lunch break still plays in one go.

## Controls

| Key | Action |
| --- | --- |
| Space | play / pause (restarts once a replay has ended) |
| 1 2 3 4 | 1x, 4x, 16x, 64x |
| L | jump to live (follow mode) |
| R | record 15 s to WebM |
| drag timeline | seek |
| mouse | orbit / zoom; auto-rotate resumes after 4 s |

## Sources

| Mode | Reads | Live |
| --- | --- | --- |
| default | the newer of `~/.claude/projects/<slug>/*.jsonl` and the newest Codex rollout whose `cwd` is `--cwd` | yes, tails the file |
| `--claude`, `--codex` | the same, restricted to one agent | yes |
| `<file.jsonl>` | that session; Claude Code or Codex is detected from the first line | yes, unless `--no-live` |
| `-- claude ...`, `-- codex ...` | waits for the session that the started agent creates | yes |
| `--git [N]` | `git log --name-status` of the last N commits | no |

Codex CLI rollouts (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`) are read in both of their shapes: direct `exec_command` / `apply_patch` calls, and code-mode `exec` cells that call several `tools.*` at once. Codex does most of its work through the shell, so orbitrace classifies each command by what it runs: `cat`, `nl` and `sed -n` are reads, `rg`, `grep`, `find` and `ls` are searches, `sed -i` is an edit, and `apply_patch` headers are edits and new files. Subagents are linked to their parent by `parent_thread_id` and labelled with their nickname. Token usage comes from `token_count` events; Codex counts cached input inside `input_tokens`, so fresh tokens are input minus cache plus output.

OpenCode and Gemini CLI logs are not supported yet. The ingest layer (`src/ingest/`) turns each source into one flat `OrbitEvent[]`, so adding a source means writing one parser plus its tests.

## How it works

```
session.jsonl / rollout.jsonl / git log
        │  src/ingest  (parse, dedupe usage, classify shell commands, map paths to repo-relative)
        ▼
  OrbitEvent[]  ──►  src/server.ts  GET /api/snapshot, SSE /api/stream (tails the file)
                                  │
                                  ▼
  web/main.ts   OrbitModel (tree + timeline + weights) ─► Playback (scrub, speed, live follow)
                │                                          │
                ▼                                          ▼
  web/graph.ts  three.js: InstancedMesh nodes, additive edges,   web/hud.ts  stats, hot list,
                comet trails, pulse shader, UnrealBloom          histogram, ticker
                                  │
                                  ▼
  web/recorder.ts  canvas + overlay ─► MediaRecorder ─► orbitrace-*.webm
```

The core (`src/core/`) has no DOM and no three.js, so the tree, layout, timeline and playback logic is unit-tested in Node.

## Develop

```bash
pnpm install
pnpm dev            # vite dev server for web/ (needs a running `node dist/cli.js` for /api)
pnpm build          # tsc to dist/ + vite build to dist/web
pnpm typecheck
pnpm test           # unit tests
pnpm test:e2e       # builds, then renders real sessions in headless Chrome and checks pixels
```

`pnpm test:e2e` needs Chrome (or a Playwright Chromium in its cache) and `ffprobe`, which checks the recorded WebM. Set `ORBITRACE_SHOTS=<dir>` to save the screenshots it checks.

## Privacy

orbitrace only reads: the session log you point it at (or the newest one for the folder), the repo's file list, and `git log` in `--git` mode. File contents are never read or sent. The server binds to `127.0.0.1` only. A recording contains whatever is on screen, including file paths, so look at a clip before you post it.

## Limits

- Token numbers per file are an estimate (tool output length / 4). Agents report tokens per model call, not per file.
- Codex support was written from the structure of the rollout format, which is not documented and has changed during 2026. If a newer Codex version logs something orbitrace does not recognise, it shows up as a grey `tool` event instead of breaking.
- Very large sessions (100k+ events) take a few seconds to parse and send a snapshot of tens of MB to the browser.

## License

MIT
