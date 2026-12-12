# CLAUDE.md

## What This Is

GlassBox: a live 3D view of what a coding agent is doing inside a repo. Files and folders render as a 3D graph in the browser; the node the agent is reading or editing lights up, failures heat up red, and a time-travel scrubber replays the session. A `replay --git` mode renders a repo's history Gource-style for sharing.

Done for v0 means: point it at a real Claude Code session JSONL (`~/.claude/projects/<slug>/<session>.jsonl`) and see the file touches replay in a 60 FPS WebGL2 scene with a working scrubber.

## Known constraints

- The npm name `glassbox` is taken (v1.2.3). `npx glassbox` is not available; pick a scoped or alternate package name before publishing.
- Claude Code session JSONL carries token usage per assistant turn, not per file. Any "tokens per file" number is an attribution heuristic and must be labelled as one in the UI.
- Every LLM call (if any is ever added) goes through turac-llm-router-pro (`TURAC_LLM_ROUTER_URL`, `TURAC_LLM_ROUTER_KEY`).

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), recorded as a `Status:` line. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
