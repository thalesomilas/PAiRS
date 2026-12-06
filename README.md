# PAiRS

[![Marketplace](https://img.shields.io/visual-studio-marketplace/v/ThalesoMilas.pairs?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=ThalesoMilas.pairs)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/ThalesoMilas.pairs)](https://marketplace.visualstudio.com/items?itemName=ThalesoMilas.pairs)
[![CI](https://github.com/thalesomilas/PAiRS/actions/workflows/pairs-ci.yml/badge.svg)](https://github.com/thalesomilas/PAiRS/actions/workflows/pairs-ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A code graph for people who review what AI writes, and for the agents that write it.**

> **If you cannot catch the speed of AI, you are at the right place.**
> **If you do not see what AI is doing, you were probably using the wrong view.**

PAiRS parses your workspace into a queryable code graph (symbols, calls, imports, type hierarchy) and turns it into views that answer a reviewer's questions: *what did the assistant just change, where is this project fragile, and what is this class really?* Everything runs locally, from the graph, with no model tokens. The same graph is served to Copilot, Claude Code and any MCP client, so the agent and you look at one picture.

Supported languages: C, C++, Python, JavaScript, TypeScript, Java, Go, Ruby, Dart, Rust, CSS, HTML, GDScript.

All GIFs below are filmed in a real VS Code window on a small demo shop. The edits and clicks are scripted (no model was involved); everything PAiRS shows is its real output.

## Highlights

### 1. Live Changes: follow an assistant's work as structure, not as diffs

![Live Changes beside the editor while an assistant edits a shop: OrderStore gets a getInstance method, a refunds module is added and checkout switches to the singleton. Each save plays as a small diagram with a sentence; a new dependency between modules is flagged as needing attention; when the edits stop, the Whole picture sums up 15 changed symbols and notes that OrderStore is now likely a Singleton and RefundService a Strategy](assets/live-changes.gif)

An assistant writes code faster than you can read a diff. **PAiRS: Open Live Changes** shows what happened to the *structure* of the program since you last looked:

- **What may be broken comes first.** A function whose signature changed while its callers did not, a removed function that is still called, a new dependency between modules, changed inheritance. Each is one plain sentence; click it to jump there.
- **Every save plays as it happens.** New types and functions, new or dropped calls, renames and removals are drawn as a small diagram with a caption, and listed in the PAiRS panel.
- **The whole picture when the work stops.** When the agent goes quiet, the panel turns to one diagram of the session's twelve most important changes and a summary: how many symbols changed, how many need attention, and which **design patterns likely shifted** ("OrderStore likely now a Singleton").
- **It is the net result.** Code that was added and removed again does not show. **Mark reviewed** starts again.
- **Agent-aware.** Edits by Copilot agent mode, Claude Code, Cursor or Cline open the panel on their session; your own typing stays quiet. **Git worktrees** of the repository (one per agent, say) are watched too.
- **Replayable.** Recording is off by default; *PAiRS: Start Recording Changes* keeps names, signatures and paths (never function bodies) in `.pairs/recordings/` for *Replay Recording…*.

The ranking follows fixed rules, not an understanding of the code: a flipped condition counts as a detail. [How it decides](docs/LIVE_VIEW.md#9-what-to-look-at-net-view-ranking-sources).

### 2. Project map: where the project is fragile, at a glance

![The PAiRS module map of the shop: two subsystems with a cycle between src/billing and src/store. Colour by risk turns src/billing red; clicking it opens a card with risk 100, high churn, 0% tested, in a cycle, its hotspot files and three anti-patterns. Then colour by churn, tests and anti-patterns, and src/store's card](assets/project-map.gif)

**PAiRS: Show Module Map** draws the modules as columns ordered by dependency layer, grouped into detected subsystems, with cycles (amber), drift across subsystem boundaries (red) and the edges to cut to break a cycle. **Colour by** paints the same map with what the graph alone cannot tell:

| Colour by | From | Tells you |
|---|---|---|
| **risk** | all of the below | where a change is most likely to hurt |
| **churn** | git history, last 90 days | what keeps changing |
| **tests** | the graph | share of exported functions a test calls |
| **anti-patterns** | the graph | god classes, long methods, cycles… per module |

Click a module for its card: risk score and why, size, fan-in/out, test share, churn, hotspot files and anti-patterns. The same ranking is a command for agents and CI:

```
$ pairs analyze --kind risk
- src/billing [risk 100] 2f/49s, in 2/out 1, 0% tested, 14c/258l, 3 AP — high churn, 0% tested, in cycle; hot: src/billing/orderManager.ts
- src/store [risk 55] … — in cycle, fan-in 2
Cycle: src/billing <-> src/store
Layer violations (cut to break cycles): src/billing -> src/store
```

Git history is read only in a trusted workspace and cached per commit in `.pairs/churn.json`; without it, risk ranks on the rest.

### 3. Design patterns and anti-patterns

![A class diagram of src/billing exported from the editor: OrderManager is tagged God class and Type cycle, PriceCalculator is tagged Strategy. Then a terminal: pairs class_info PriceCalculator ends with likely patterns: Strategy, delegates to a swappable PricingRule; pairs analyze --kind anti_patterns lists God class OrderManager, Long method sumLines and a type cycle, each with its numbers](assets/patterns.gif)

PAiRS reads design intent from the structure it already has (members, inheritance, has-a relations):

- **Likely patterns:** Singleton, Builder, Factory, Strategy, Decorator, Proxy, Composite, Observer, Adapter, each with its evidence ("delegates to a swappable PricingRule").
- **Anti-patterns:** god class, long method, long parameter list, type cycles, deep inheritance, hub files, and the more heuristic feature envy, data class and refused bequest. Each comes with numbers against a threshold, most severe first.

They show where you already look: as stereotypes in **PAiRS: Export Diagram** class diagrams (Mermaid), in `class_info` and `class_diagram`, in `analyze --kind anti_patterns`, in the project map, and in Live Changes when an edit shifts a pattern. Both are structural hints and are labelled "likely", like fuzzy edges.

### 4. Safe, atomic rename

**The one thing most agent code-search tools do not do: PAiRS can write.** `rename_symbol` renames a symbol and every reference site the graph can verify (callers, readers, writers, implementers) in one pass, and aborts untouched if any site can't be matched safely. Every edge carries a confidence label (`resolved` / `fuzzy` / `unresolved`), so a rename backed only by name-matched guesses is refused unless you opt in with `includeFuzzy`.

### 5. One graph for every agent

The same tools (§4) are Copilot agent-mode tools, a Claude Code skill, an MCP server for Cursor, Codex, Gemini CLI and others, and `pairs` CLI commands. `brief` orients an agent in one call; `impact` and `diff_impact` give the blast radius of a change; `context_pack` replaces four lookups with one. Answers are compact prose by default, so they cost few tokens.

---

## 0. 60-second quickstart

```bash
# Get the CLI: install the VS Code extension (§1, bundles dist/cli.js) or build from source (§7).
cd your-project
pairs index                 # builds .pairs/index.db (SQLite, safe to .gitignore)
pairs find_symbol login     # where is it defined?
pairs impact login          # what breaks if I change it?
pairs diff_impact           # what does my current, uncommitted change break?
pairs rename_symbol login signIn   # renames every reference site, one atomic pass
```

**Test coverage report** (not an agent tool, so it costs AI requests nothing): **PAiRS: Test Coverage Report** in VS Code, or `pairs coverage [path] [--status none,uncertain] [--exported-only] [--depth N] [--limit N] [--json]`. A short plain-text report that gives every function a **confidence** that some test runs it, with the call path that leads there (`via test → a → b`). Each step lowers it: a call ×0.97, a function passed as a value ×0.85, a nested function ×0.9, a call through an interface split over its implementations, a name-only (fuzzy) call ×0.5 from a test and ×0.1 deeper. Only 90% or more counts as **covered**; anything lower is listed as **uncertain**, so a doubtful case is never reported as covered. Checked against a real V8 run of PAiRS's own tests, 97.5% of "covered" functions ran; the misses were calls made only on error paths. It is a **static estimate**, not a test run: a covered function may still have lines that never ran, and calls the graph cannot see (getters read as properties, dispatch by string, mocks) are missed. Test code is recognised by naming in every supported language or by importing a test framework; host entry points (`main`, `activate`) are listed apart instead of as untested. VS Code also copies the report to the clipboard, so it reaches an AI chat only when you paste it.

Every command prints compact prose by default (cheapest for agents and humans); `--json` gives compact JSON for scripts, `--pretty` indented JSON. Don't know the exact symbol name? `pairs grep_symbols <pattern>` searches names/signatures/doc text; `pairs context_pack <name>` bundles a symbol's definition, callers, callees, and module position into one call instead of four.

---

## 1. Installing the VS Code extension

**Requirements:** VS Code 1.101 or newer. Nothing else to install — the extension bundles its parsers and runs the CLI on VS Code's own runtime, so no separate Node.js is needed. Works on Windows, macOS and Linux (one platform-independent package).

1. Open VS Code → **Extensions** (`Ctrl+Shift+X` / `Cmd+Shift+X`).
2. Search for **PAiRS** and install (publisher `ThalesoMilas`, ID `ThalesoMilas.pairs`), or install the `.vsix` directly: `code --install-extension pairs-<version>.vsix`.
3. **Reload the window** if prompted.
4. Open a workspace folder — PAiRS activates automatically (`onStartupFinished`) and indexes it in the background. Progress shows in the bottom-right notification area.

The index lives in `.pairs/index.db` (SQLite) inside your workspace. `.pairs/` ignores itself, so your `.gitignore` and working tree stay untouched; everything in it is derived and rebuilt on demand.

On activation PAiRS also puts a `pairs` launcher in `~/.local/bin` (`%LOCALAPPDATA%\Pairs\bin` on Windows) so the CLI works in any terminal — add that directory to `PATH` if it is not already.

**Footprint.** The package is ~1.6 MB. Grammars load lazily per language and are released after a minute of inactivity, caches are dropped when idle, unchanged files are skipped on re-index, and edits are debounced and applied incrementally.

**Privacy.** Everything runs locally: no network requests, no telemetry. Source code never leaves your machine through PAiRS (what an agent does with a tool's answer is up to that agent).

A multi-root workspace gets one independent index per folder.

## 2. Using it in VS Code

![PAiRS walkthrough: Find Symbol, hover insight, Relations call tree, Module Map, action menu, re-index, and the Testing view](assets/demo.gif)

The GIF walks the features on a small demo project (`src/catalog`, `src/cart`, `src/checkout`, `src/app`): Find Symbol, hover insight, the Relations call tree, the Module Map, the action menu, re-indexing, and the extension's test suite in VS Code's Testing view (490 tests passing).

### Commands (Command Palette → `Ctrl+Shift+P` / `Cmd+Shift+P`)

| Command | What it does |
|---|---|
| **PAiRS: Re-index Workspace** | Incremental re-index (also runs automatically on activation and on every file save/create/delete). |
| **PAiRS: Rebuild Index From Scratch** | Drops the SQLite store and reparses everything. Use this if the index looks stale or corrupted — a plain re-index short-circuits unchanged files and can't recover from a broken store. |
| **PAiRS: Find Symbol** | Quick-pick search by symbol name (bare or qualified, e.g. `login` or `AuthService::login`); jumps to its definition. |
| **PAiRS: Show Module Map** | The project map ([Highlights §2](#2-project-map-where-the-project-is-fragile-at-a-glance)): subsystems, layers, cycles and drift, coloured by risk, churn, tests or anti-patterns; click a module for its card, Enter to reveal it. |
| **PAiRS: Open Live Changes** | Structural changes since you last looked ([Highlights §1](#1-live-changes-follow-an-assistants-work-as-structure-not-as-diffs)). |
| **PAiRS: Export Diagram** | Class diagram, call graph or module map as Mermaid, in a new document. |

### Hover insight

Hover any function, type or variable in an indexed file and PAiRS adds a short section under the language's usual hover. What it shows depends on what you're hovering:

- **Functions and methods:** callers (each link jumps to the call site) and callees.
- **Classes, structs, interfaces, traits and enums:** what the type extends or implements, its subtypes, what uses it, and its members.
- **Variables, fields and constants:** the declared type, plus what reads and what writes it.

Each row lists the first few matches, and files you opened recently come first. Click a name to jump to it, or **+N more… / peek all** to open the full list in a peek view. Only verified (resolved) references are listed by default. It adds to VS Code's built-in hover and doesn't change any keybinding or Go to Definition. Turn it off with `pairs.hover.enabled` (see §5).

### Relations window

The Relations window is a call diagram in the bottom panel, much like Source Insight's Relation Window. It's **off by default**: run **PAiRS: Show Relations Window** or set `pairs.relations.enabled`. It draws the symbol under the cursor in the middle, with what depends on it on the left and what it depends on on the right. Arrows always point from the dependent to the dependency:

| You click a… | Left | Right |
|---|---|---|
| function or method | callers | callees |
| class, interface, struct or enum | subtypes and users | supertypes |
| variable, field or constant | readers and writers | its type |
| module | importers | imports |

- **Following the cursor.** The diagram follows the cursor as you click or move around the code, but not while you type. **Follow** / **Pinned** freezes the current diagram.
- **Navigating.** Click a box to jump there: the call site for a caller, the declaration otherwise. Double-click a box to center the diagram on it. **+N** expands a node another level, **+N more…** lists the rest, and **‹ ›** (or <kbd>Alt</kbd>+<kbd>←</kbd>/<kbd>→</kbd>) moves through the history.
- **Reading it.** Connectors are colored by relation: calls, extends/implements, uses, reads, writes, type. Recursion is marked ↻, test-only users are dimmed and listed last, and fuzzy matches (off by default) are dashed.
- **View controls.** The depth buttons set how many levels each side shows. <kbd>Ctrl</kbd>+wheel zooms and dragging pans.
- **Hover.** While the window is visible, it replaces the PAiRS hover section. Close the panel and the hover comes back.

Nothing runs while the window is hidden. Each diagram takes a few batched index queries, typically under 100 ms.

### Status bar

Bottom-right shows `pairs <N> sym · <P>% fuzzy` — total indexed symbols and the percentage resolved by fuzzy (name-only) matching rather than a verified reference. Lower fuzzy % means more reliable `impact`/`who_calls` results. Hover for a breakdown (files, symbols, edges, unresolved references); click to trigger a re-index.

### Copilot agent-mode tools

PAiRS registers its analysis functions as native VS Code Language Model Tools, so **GitHub Copilot in agent mode can call them directly** (no MCP server needed) — `find_symbol`, `get_symbol`, `outline`, `grep_symbols`, `context_pack`, `impact`, `diff_impact`, `hierarchy`, `who_calls`, `call_path`, `class_info`, `file_deps`, `module_map`, `analyze`, `rename_symbol`. See §4 for what each does. In **untrusted workspaces** (Workspace Trust restricted mode) `diff_impact` is disabled because it runs `git`; everything else works.

Each tool can be turned off individually with `pairs.disabledTools` (§5). The registration path is covered by automated tests (`src/adapters/vscode/lmTools.test.ts`): every `pairs_*` tool is registered, disabled tools are skipped, and invoking `pairs_find_symbol` returns the definition as text. We have not verified the Copilot Chat UI itself (the tool picker under *Configure Tools*) because it needs a signed-in Copilot account.

### Claude Code integration

On activation, PAiRS installs a Claude Code skill (`SKILL.md`) so Claude Code drives the same functionality through the `pairs` CLI. By default it goes to `~/.claude/skills/pairs/` (setting `pairs.skillLocation`: `user` | `workspace` | `off`) and is rewritten only when its content changes, so worktrees stay clean.

### Live Changes, caller counts and diagrams

- **PAiRS: Open Live Changes**: see [Highlights §1](#1-live-changes-follow-an-assistants-work-as-structure-not-as-diffs). Worktree watching needs a trusted workspace and starts when the panel is first opened (`pairs.liveView.worktrees`, `pairs.liveView.maxWorktrees`); a session closes after `pairs.liveView.agentIdleSeconds` of quiet.
- Declarations show how many callers and subtypes they have; click to list them (`pairs.codeLens.enabled`).
- **PAiRS: Export Diagram** writes a class diagram (with likely patterns and anti-patterns as stereotypes), call graph or module map as Mermaid.

### MCP server (Claude Code, Cursor, Codex, Gemini CLI, etc.)

For any MCP-capable client, `pairs mcp` runs PAiRS as a standalone MCP server over stdio. It exposes every tool in §4 automatically (`find_symbol`, `outline`, `impact`, `rename_symbol`, …) with the same descriptions and JSON Schemas the VS Code Language Model Tools use, backed by the same `.pairs/index.db` store. It indexes the workspace on startup, then keeps the index fresh in the background for the life of the session (the same watch machinery as `pairs watch`).

**Claude Code:**

```
claude mcp add pairs -- pairs mcp
```

**Generic `mcpServers` config** (Cursor, Codex, Gemini CLI, or any other MCP client's config file):

```json
{
  "mcpServers": {
    "pairs": {
      "command": "pairs",
      "args": ["mcp"]
    }
  }
}
```

Pass `--root <dir>` if the server should index a workspace other than its own cwd, e.g. `"args": ["mcp", "--root", "/path/to/repo"]`.

**PreToolUse hook (nudge Claude Code off grep and onto the graph).** Run `pairs setup claude` once from your workspace root: it idempotently merges a `PreToolUse` hook into `.claude/settings.json` (preserves everything else already there — other hooks, permissions, etc. — and running it again is a no-op). After that, whenever Claude Code is about to run `Grep`, or a `Bash` command that's a plain `grep`/`rg` call, for a pattern that matches an indexed symbol, the hook adds a short note to the tool call with the symbol's definition site(s) and a one-line tip to use `pairs who_calls`/`impact` instead — without blocking or altering the grep itself. It fails open by design: any error, a missing index, or a non-identifier pattern (e.g. a regex) all just produce no output and exit 0, exactly as if the hook weren't installed. It never re-indexes and opens `.pairs/index.db` read-only, so it adds no meaningful latency.

## 3. Using the `pairs` CLI

The extension bundles a CLI (`dist/cli.js`) for terminal use, CI pipelines, and Claude Code. If you have the repo/npm package rather than just the `.vsix`, it's exposed as the `pairs` binary. Commands work from any subdirectory or git worktree: the root is the nearest ancestor containing `.pairs/index.db` or `.git` (override with `--root` or `PAIRS_ROOT`). A linked worktree is seeded from the main worktree's index on first use.

```
pairs <command> [args]
```

| Command | Usage | Description |
|---|---|---|
| `index` | `pairs index [--rebuild]` | Full index (or full rebuild with `--rebuild`, dropping the store first). Prints a JSON report. |
| `stats` | `pairs stats [--json]` | Index size and resolution quality (files, symbols, edges, fuzzy rate): two lines of prose, or JSON with `--json`. |
| `find` (via `query`) | `pairs query '<sql>'` | Raw read-only SQL against the graph schema (`File`, `Symbol`, `Edge`, `PendingRef`) for anything not covered by a dedicated command. |
| `watch` | `pairs watch` | Indexes once, then watches the workspace and incrementally re-indexes on save. `Ctrl-C` to stop. |
| `mcp` | `pairs mcp [--root <dir>]` | Runs PAiRS as an MCP server over stdio for any MCP-capable client (Claude Code, Cursor, Codex, Gemini CLI, …) — see §2. |
| `files` | `pairs files [pattern] [--paths] [--naked]` | Lists/searches indexed non-source filenames (a glob like `*.txt` or `Pic*.svg`). `--paths` also matches against full paths. |
| `read` | `pairs read <path> [startLine] [endLine]` | Prints a file, or a 1-indexed inclusive line range. Out-of-range values clamp rather than error. |
| `setup claude` | `pairs setup claude` | Idempotently wires the PreToolUse hook (see §2) into `.claude/settings.json`, merging with whatever's already there. Safe to re-run. |
| `hook pretooluse` | `pairs hook pretooluse` | The PreToolUse hook body itself (reads Claude Code's hook JSON from stdin). You don't run this directly — `pairs setup claude` wires it in. |

Every tool below (`find_symbol` through `context_pack`) is also a subcommand: `pairs <tool> [args]`. **Output is compact prose by default** — the same text Copilot's Language Model Tools return (see §4). Pass `--json` for compact, slimmed JSON (no internal ids; default-valued fields omitted) to pipe into `jq` or a script, or `--pretty` for indented JSON. `--naked` is accepted and ignored (it was the old opt-in for prose). `pairs query` always prints JSON, compact unless `--pretty`.

Lists are bounded (default 20–25 rows) and end with `… +N more (pass limit=M)`; re-run with `--limit M` / `--offset N`. Every tool input field is a `--flag` (also `--kebab-case` / `--flag=value`; booleans `--flag` / `--no-flag` / `--flag false`; lists comma-separated; `--kind`, `--lang`, `--regex` are shorthands for `kinds`, `langs`, `isRegex`), unknown flags are rejected with the valid list, and `pairs <tool> --help` / `pairs --help` print usage generated from the tool schemas. An empty index answers with one line telling you to run `pairs index`.

## 4. Reference: agent tools / CLI commands

These are the same operations, exposed as VS Code Language Model Tools (Copilot, prose output) or CLI subcommands (Claude Code / scripts / CI; prose by default, `--json` for structured output):

| Tool | Purpose |
|---|---|
| `brief` | One-shot orientation of the whole indexed workspace: languages/size, detected subsystems (with hub symbols and dependency layer), likely entry points, cycle/drift counts, and 3 suggested next commands — entirely derived from the index, no LLM summarization. Call this **first, once per session**, instead of open-ended grep/Read exploration. Capped at ~6,000 characters. CLI: `pairs brief [--write] [--naked]` — `--write` also saves the prose to `.pairs/BRIEF.md`. |
| `find_symbol` | Locate a symbol's definition(s) by name. Pass `preview: true` (CLI: `--preview`) to inline each hit's doc line and first body lines — usually removes the follow-up `Read`. |
| `get_symbol` | Full declaration (signature, doc, span, members) without reading the whole file. |
| `outline` | A file's symbols in order — its structural shape. |
| `grep_symbols` | Search names/qualified names/signatures/doc text by substring or regex (CLI: `--regex`) — for "I don't know the exact symbol name" instead of grep-and-Read. |
| `context_pack` | One bundle for a symbol or file (CLI: `--path <file>` for the latter): definition, direct callers, direct callees, type hierarchy, and enclosing module boundary — replaces several separate calls when you need broad context fast. |
| `impact` | Everything that transitively depends on a symbol ("blast radius"). Call before changing/removing it. Pass `kinds: ["CALLS"]` (CLI: `--kinds CALLS,READS`) to slice by edge type. |
| `diff_impact` | Blast radius of the **current change**: maps the git diff's changed line ranges to the symbols containing them, then walks all of their dependants in one merged pass. Use instead of reading the diff and calling `impact` per changed function — a dependant reached from several changed symbols appears once, tagged with how many reach it. Defaults to the working tree; `--rev main...HEAD` for a range, `--staged` for the index. Changed lines inside no symbol (imports, module-level code, unindexed files) are listed separately, never silently dropped. |
| `hierarchy` | Type ancestors (extends/implements) and descendants. |
| `who_calls` | Direct callers or callees, one hop. |
| `call_path` | Compact call structure: callers of a symbol up to `depth` levels as an indented tree (a file path only where it changes, `~` = fuzzy, `^` = already listed), or with `from` the shortest entry-to-target call paths. CLI: `pairs call_path X [--from Entry] [--depth N]`. |
| `class_info` | A type in one call: ancestors, subtypes, members, users (grouped by file), likely design patterns and anti-patterns. CLI: `pairs class_info T`. |
| `file_deps` | File-level importers or imports, optionally transitive. |
| `module_map` | Subsystems, cycles, layers, fan-in/fan-out, and drift; pass a `boundary` to see exactly what one module uses from another. |
| `analyze` | Workspace-wide: `dead_code`, `fan_out`, `cycles`, `test_gap`, `anti_patterns` (god class, long method/params, type cycles, deep inheritance, hubs, likely feature envy/data class/refused bequest; thresholds: `DEFAULT_THRESHOLDS` in `antiPatterns.ts`), `risk` (modules ranked by git churn, test share, cycles, fan-in and anti-patterns, with the reasons). |
| `class_diagram` | Types of a file, folder or around one type as a Mermaid class diagram, with likely design patterns and anti-patterns as stereotypes. |
| **`rename_symbol`** | **The headline feature.** Renames a symbol and every reference site the graph can verify — callers, readers, writers, implementers — in one atomic pass. Aborts untouched if any site can't be matched safely, or if the new name is already declared in the same file/impl block — re-index and retry, or pick another name. A fuzzy (name-only, unverified) reference site is excluded by default; pass `includeFuzzy` to include it anyway. Same-named symbols in *other* files are reported, not blocked. No built-in undo; revert via git. |

## 5. Configuration

**Settings** (VS Code Settings → search "PAiRS"):
- **`pairs.disabledTools`** — array of tool names (e.g. `["analyze"]`) to skip registering as Copilot Language Model Tools.
- **`pairs.skillLocation`** — where the Claude Code skill is written: `user` (default, `~/.claude/skills/pairs/`), `workspace` (each folder's `.claude/skills/pairs/`) or `off`.
- **`pairs.hover.enabled`** (default `true`): turns the hover insight section on or off. Takes effect immediately, with no reload.
- **`pairs.hover.maxItems`** (default `5`, range 1–20): how many related symbols each row lists before the rest go behind "+N more…".
- **`pairs.hover.includeFuzzy`** (default `false`): also lists name-only (fuzzy) matches, marked with `?`.
- **`pairs.relations.enabled`** (default `false`): shows the Relations window in the panel. **PAiRS: Show Relations Window** turns it on.
- **`pairs.relations.depth`** (default `2`, range 1–6): how many levels each side of the diagram starts with. The window's depth buttons change it for the session.
- **`pairs.relations.maxPerNode`** (default `12`, range 3–50): how many related symbols a node shows before the rest go behind "+N more…".

Not indexed: `.gitignore`d paths, dot-directories, `node_modules` and other build/vendor directories, and nested git repositories.

## 6. Troubleshooting

**"PAiRS: ... command not found"**
Run **Developer: Reload Window**. Check **Help → Toggle Developer Tools → Console** for activation errors.

**Index looks stale or wrong**
Run **PAiRS: Rebuild Index From Scratch** (a plain re-index skips unchanged files and can't self-heal a corrupted store).

**`pairs` is not found in a terminal**
Make sure `~/.local/bin` (`%LOCALAPPDATA%\Pairs\bin` on Windows) is on `PATH`, then open a new terminal. The launcher is rewritten on every activation.

**Node version errors when building/running from source**
The store uses Node's built-in `node:sqlite`, which requires **Node ≥ 22**.

Still stuck? [Open an issue](https://github.com/thalesomilas/PAiRS/issues/new/choose) with the PAiRS version, your OS and the output of `pairs stats`.

## 7. Building from source

Requires Node ≥ 22.

```bash
npm ci
npm run build          # minified bundles → dist/, grammars → dist/grammars (npm run build:dev for unminified)
npm run check          # typecheck + lint + tests
npm run package        # → pairs-<version>.vsix
npm run install:vscode # build + test + package + code --install-extension, end to end
npm run link-cli       # optional: put the dev `pairs` on PATH (npm run unlink-cli to remove)
```

**Tests inside VS Code.** `npm run test:vscode` downloads VS Code into `.vscode-test/` and runs `test/vscode/` against the built extension, on a temporary workspace and home directory (on a headless Linux machine, prefix it with `xvfb-run -a`). To run them from the **Testing** view, install the recommended *Extension Test Runner* (`ms-vscode.extension-test-runner`) and run `npm run build` first; the unit tests appear there through the Vitest extension. `npm run record-demo -- live|map|patterns` re-records the Highlights GIFs (Linux, needs `Xvfb`, `ffmpeg` and `python3`). It builds the demo shop from `scripts/demo/project.js` (with a git history), runs `scripts/demo/<scene>.js` as a VS Code extension test and films the window; webview clicks go through XTest (`scripts/demo/xinput.py`), with the map's click plan in `PAIRS_DEMO_PLAN`.

`npx vscode-test --label copilot-simulation` runs a second VS Code test where no Copilot is driven: a simulated coding assistant types a new class and then changes `login` in the demo workspace, and the tests check what PAiRS reports (added, changed, removed, and the unchanged caller of a changed function). `bash scripts/record-live-view-test.sh` films that run into the GIF below (Linux, needs `Xvfb` and `ffmpeg`).

![Live Changes during a simulated Copilot run in a real VS Code window: a new SessionStore class is listed as NEW, then login is flagged as needing attention because its signature changed while its caller did not, with a diagram and captions](assets/live-view-copilot-test.gif)

The first build compiles the GDScript grammar to wasm (no prebuilt exists), which downloads a small toolchain once and caches the result. See [CONTRIBUTING](https://github.com/thalesomilas/PAiRS/blob/main/.github/CONTRIBUTING.md).

---

**License:** [MIT](LICENSE) | **Changelog:** [CHANGELOG.md](CHANGELOG.md) | **GitHub:** [thalesomilas/PAiRS](https://github.com/thalesomilas/PAiRS)
