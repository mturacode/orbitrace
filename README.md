# orbitrace

Watch your coding agent orbit your codebase.

orbitrace opens a 60 FPS WebGL view of your repo in the browser. Every file and folder is a node in a radial 3D tree. While Claude Code works, a comet flies to each file it reads, greps or edits. Edits glow gold, failed tool calls pulse red, and the header shows the context window filling up. A scrubber lets you rewind the whole session. `--git` replays your commit history the same way, and the `REC` button saves a 15 second WebM clip you can post as is.

```bash
npx orbitrace                 # latest Claude Code session for this folder, live
npx orbitrace -- claude       # start an agent and watch it from its first move
npx orbitrace --git 300       # replay the last 300 commits
```

There are no runtime dependencies, no accounts and no network calls. It reads files that are already on your disk and serves the viewer on `127.0.0.1`.

## What you see

- **Nodes** are files and folders. A node's size grows with how often it was touched. Folders sit on inner rings and files on the outer ones. Paths outside the repo are grouped under `⟨outside⟩`.
- **Comets** are agents. The main session is cyan. Each subagent gets its own colour, and its trail shows its recent path.
- **Heat** decays over a few seconds of replay time. A file that is read over and over stays hot. Edits are gold and errors are red.
- **Header stats:** the context window (input plus cache tokens of the latest turn) and fresh tokens (input, cache creation and output, deduplicated per message). It also counts tool output, tool calls, files touched and errors.
- **Hot files** lists the hottest files right now. The `≈ est.` column is the size of tool output attributed to each file, shown in tokens (characters divided by 4). Claude Code logs tokens per turn, not per file, so this number is an estimate and is labelled as one.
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
| default | newest `~/.claude/projects/<slug>/*.jsonl` for `--cwd` | yes, tails the file |
| `<file.jsonl>` | that session | yes, unless `--no-live` |
| `-- claude ...` | waits for the session that the started agent creates | yes |
| `--git [N]` | `git log --name-status` of the last N commits | no |

Codex, OpenCode and Gemini CLI logs are not supported yet. The ingest layer (`src/ingest/`) turns each source into one flat `OrbitEvent[]`, so adding a source means writing one parser plus its tests.

## How it works

```
session.jsonl / git log
        │  src/ingest  (parse, dedupe usage by message id, map paths to repo-relative)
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

## License

MIT
