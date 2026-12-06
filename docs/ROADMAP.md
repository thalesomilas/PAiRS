# PAiRS Roadmap

Positioning: **the code graph an agent can trust enough to edit with.** Graphify
(main competitor) wins on reach (MCP, 20+ agent platforms, always-on hooks),
breadth (37+ languages, docs/PDF/images) and marketing (a single "71.5x fewer
tokens" number). PAiRS wins on correctness: resolved/fuzzy confidence on every
edge, atomic `rename_symbol`, diff blast radius (`impact --changes`), incremental
SQLite store, native Copilot tools. Strategy: close the reach gap cheaply and keep precision as the
moat, rather than competing on breadth.

## Gap analysis (2026-09-29)

| Area | Graphify | PAiRS | Priority |
|---|---|---|---|
| MCP server | yes | **dropped** (2.0: CLI + skill + Copilot tools instead) | — |
| Always-on agent hook | PreToolUse nudge | **none** | P0 |
| Session orientation | GRAPH_REPORT.md | module_map only | P0 |
| Edge precision (self-index) | n/a | 25% fuzzy | P0 |
| Safe writes (rename) | no | **yes** | moat |
| Diff blast radius | PR impact | **impact --changes** | moat |
| Languages | 37+ | 13 (no C#, Kotlin, PHP, Swift) | P1 |
| Shortest path / explain | `path`, `explain` | no | P1 |
| Published token benchmark | 71.5x claim | none | P1 |
| Docs/ADRs as graph nodes | yes (LLM pass) | filenames only | P2 |
| Git hooks / CI mode | post-commit rebuild | CLI only | P2 |
| Multi-agent installers | 20+ | VS Code + Claude skill | P2 |

## Sprints

**Sprint 1 — Reach + trust (in progress)**
- T1 MCP server adapter (`pairs mcp`), every tool auto-exposed, live index.
  (Shipped in 0.29, removed in 2.0: agents use the CLI/skill, Copilot the LM tools.)
- T2 Receiver-type inference for TS/JS(/Python): fuzzy rate < 12% on self-index.
- T3 `brief` orientation tool + Claude Code PreToolUse hook (`pairs hook`,
  `pairs setup claude`) that *answers* identifier greps from the graph.

**Sprint 1 status (2026-09-29): code done, QA + merge pending.** Branches
(worktrees under `.claude/worktrees/agent-<id>/`, not pushed):
- T1 `worktree-agent-a4d50fba1669e65ed` @ cc9f8a8: architect-accepted.
- T2 `worktree-agent-adf538bb51d0989c4` @ 17f58c5: accepted, target missed
  (fuzzy 0.242 → 0.221). Remaining fuzzy mostly bare calls to local
  `let` closures (`extract`, 210 edges): add a local-binding shadowing rule
  (→ Sprint 2 T2b). unresolvedRatio 0.6338 (ratchet updated).
- T3 `worktree-agent-ad55f6a85b2ee7829` @ c9752fd: architect-accepted.

Next session:
1. Haiku QA on all 3 branches: typecheck/lint/test/build, plus
   `stats` on T2, `brief`, `hook pretooluse`
   (valid + malformed stdin), `setup claude` idempotence.
2. Merge T1 → T3 → T2 into main. Expect conflicts in cli/index.ts
   (hook/setup/brief) and precision.test.ts (take T2's constants, then
   re-measure). Re-run full tests.
3. Housekeeping: pin new deps (lockfile is gitignored); untrack `.pairs/index.db-wal`; gitignore
   `.claude/worktrees`; fix CLAUDE.md refs to scripts that don't exist; stop
   indexing nested local functions as symbols; interface-method rename
   should reach implementers.
4. Commit this ROADMAP; update README/CLAUDE.md for brief/hook/setup.

**Sprint 2 — Proof + breadth**
- T2b: local-binding shadowing in the resolver (target fuzzy < 0.12).
- Reproducible token benchmark (`scripts/bench/`): canned agent questions on
  3 public repos, pairs vs grep+Read, published in README.
- [x] Shortest call path: `who_calls --from/--to`. `explain` tool still open.
- [x] Coverage report (CLI `pairs coverage`, VS Code command; deliberately not an
  agent tool): static test reachability with a per-function confidence (covered only at ≥90%,
  calibrated against a V8 run: 97.5% precision), per-module covered ratio, instant. Planned: complexity-based "needs X% coverage" target;
  optional measured coverage from LCOV/Cobertura reports.
- Languages: C#, Kotlin, PHP (each with precision fixtures).

**Tool surface (2.0, done)**: 17 → 9 Copilot tools (~3.3k → ~1.5k tokens per
request): get_symbol → `find_symbol --full`, call_path → `who_calls --depth/--from/--to`,
diff_impact → `impact --changes`, hierarchy → `class_info` (old names stay CLI aliases);
brief, context_pack, analyze, class_diagram CLI-only; MCP removed.

**Sprint 3 — Workflow**
- `pairs setup <agent>` for Cursor, Codex (AGENTS.md), Gemini CLI.
- Git hook / CI mode: `impact --changes` as a PR comment.
- Docs/ADR nodes: link Markdown headings and `ADR` commits to symbols they
  name (deterministic, no LLM).

## Team and quality gates

- Code: Sonnet agents, one task per isolated worktree.
- QA: Haiku agent per sprint that runs typecheck/lint/test/build on each branch
  and exercises the new commands end to end.
- Architect review before merge: diff read, invariants G1–G4, precision tests.
- Budget: tight task specs, ≤150-word agent reports, no whole-file reads when
  `pairs` can answer.
