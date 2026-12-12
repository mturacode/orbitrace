# CLAUDE.md

## What This Is

orbitrace (working name was GlassBox): a live 3D view of what a coding agent is doing inside a repo. Files and folders render as a 3D graph in the browser; the node the agent is reading or editing lights up, failures heat up red, and a time-travel scrubber replays the session. `orbitrace --git [N]` replays a repo's commit history the same way, and REC saves a 15 s WebM.

Done for v0 means: point it at a real Claude Code session JSONL (`~/.claude/projects/<slug>/<session>.jsonl`) and see the file touches replay in a 60 FPS WebGL2 scene with a working scrubber.

## Commands

- `pnpm typecheck`, `pnpm test` (unit), `pnpm test:e2e` (build + headless Chrome pixel checks; `ORBITRACE_SHOTS=<dir>` saves screenshots).
- Never commit real session JSONL or screenshots of real sessions: tests use synthetic fixtures (`test/fixtures.ts`).
- `src/core` must stay DOM-free and three-free so it runs under vitest in Node.

## Known constraints

- The npm name `glassbox` is taken, which is why the project is `orbitrace` (free on npm as of 2026-12-12; not published yet).
- Bloom spreads a single NaN pixel over the whole frame. Any shader value that can go out of range (pow, sqrt, division) needs a guard; `test/e2e.test.ts` has a large-session regression test for this.
- Claude Code session JSONL carries token usage per assistant turn, not per file. Any "tokens per file" number is an attribution heuristic and must be labelled as one in the UI.
- Codex CLI rollouts (`src/ingest/codex.ts`) come in two shapes: direct `exec_command`/`apply_patch` calls (mid-2026) and code-mode `exec` cells whose JS input calls several `tools.*` (late 2026). The parser was written from the log structure only; `test/codex-fixtures.ts` is synthetic. Codex `input_tokens` already include cached input, unlike Claude's. Event kinds for shell commands come from `shellKind()`, a heuristic on the first real command word.
- Codex subagents are separate rollouts linked by `parent_thread_id`, found by scanning the parent's day folder and the next two (`codexSubagentFiles`).
- Every LLM call (if any is ever added) goes through turac-llm-router-pro (`TURAC_LLM_ROUTER_URL`, `TURAC_LLM_ROUTER_KEY`).

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), recorded as a `Status:` line. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
