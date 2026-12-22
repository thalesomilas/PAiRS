# Changelog

## Unreleased

- `rename_symbol` replaces files atomically and rolls back earlier writes if a later write fails.
- Incremental saves re-read file content, avoiding skipped edits when mtime and size happen to match.
- `pairs files` reports unknown flags and extra positional arguments instead of silently ignoring them.
- Module Map refreshes from the current index in place, keeping the existing diagram panel open.

## 1.4.1

- Security: `npm audit` reports no vulnerabilities. Runtime `zod` moves to 4.x (bundled into the extension), and dev-only tooling (`@vscode/vsce`, test runner) gets patched transitive dependencies. No user-facing behaviour change.

## 1.2.1

- Packaging release; no user-facing changes beyond 1.2.0.

## 1.2.0

- Live Changes says what each edit did from the code itself (not just the graph delta), and caller warnings have fewer false positives.

## 1.1.2

- Live Changes is off by default; *PAiRS: Enable Live Changes* / *PAiRS: Disable Live Changes* turn it on or off.

## 1.1.1

- Live View diagram: mouse-wheel zoom and drag-to-pan.

## 1.1.0 — breaking (tool surface)

Smaller tool surface: Copilot gets 9 tools instead of 17, and their descriptions + schemas shrink from about 13.1k to 5.8k characters (~3.3k → ~1.5k tokens per request).

### Merged tools (old names stay CLI aliases)

- `get_symbol` → `find_symbol` with `full: true` (CLI `--full`). `find_symbol` now previews by default (`preview` defaults to true; `--preview` still accepted, `--no-preview` for one line per hit).
- `call_path` → `who_calls`: `depth > 1` gives the callers tree, `from` / `to` the call paths between two symbols.
- `diff_impact` → `impact` with `changes: "working" | "staged" | <rev>`; `name` is optional. CLI `--rev X` and `--staged` still work on both names.
- `hierarchy` → `class_info`.

### CLI-only tools

- `brief`, `context_pack`, `analyze` and `class_diagram` are no longer Copilot tools (`agent: false` in the schema); they remain `pairs` commands. `pairs.disabledTools` lists agent tools only.

### Removed parameters

- `workspaceFolder`: a Copilot call goes to the folder its `path` points into (absolute path, existing relative path, or `<folder>/` prefix), otherwise the first folder.
- `isRegex` (grep_symbols): the pattern is always a case-insensitive regex; an invalid regex matches literally. CLI `--regex` is accepted and ignored.
- `langs` (find_symbol; CLI `--lang` is now an unknown flag), `includeMembers` (get_symbol; members are always included with `--full`), `fromPath` (call_path).

### Output

- Code tools answer in prose only. `--json` / `--pretty` on a code tool is an error; they still apply to `stats`, `coverage`, `query` and `files`. The parallel JSON renderers are gone.

### Removed: MCP

- `pairs mcp`, `dist/mcp-server.js` and the `@modelcontextprotocol/sdk` / `zod-to-json-schema` dev dependencies. Claude Code uses the `pairs` skill; Copilot the Language Model Tools.

### Also in 1.1.0

- Static test coverage report: per-function confidence (`pairs coverage`, *PAiRS: Test Coverage Report*).
- Live View: draggable splitter between the change list and the diagram.
- Dead code removal: dead helpers, factory, types, imports, params (no user-facing change).

## 1.0.0

- First stable release: Live Changes, the module map with risk/churn/tests/anti-pattern overlays (`pairs analyze --kind risk`), design patterns and anti-patterns, safe atomic rename, and one graph served to Copilot tools, the Claude Code skill and the `pairs` CLI.

## 0.29.0

### Agent integration

- `pairs mcp`: a Model Context Protocol server over stdio, exposing the same code tools to any MCP client (bundled as `dist/mcp-server.js`).
- `pairs brief`: one-call workspace orientation (languages, subsystems, entry points, cycles); `--write` saves it to `.pairs/BRIEF.md`.
- `pairs setup claude` wires an optional Claude Code PreToolUse hook (`.claude/settings.json`). When a Grep names an indexed symbol, the hook adds the graph's definition sites to the search. It fails open and never blocks the search.

### Resolution

- Method calls through a receiver whose type is known resolve `resolved`: an interface-typed receiver or parameter, a constructor parameter property, a `new Foo()` local, and `const x = await Static.factory()`. Interface members are indexed for this. Index schema v14; indexes rebuild once.

### Fixed

- A call such as `seen.add()` or `map.set()` was counted as `resolved` onto the one workspace function or method of that name, so `rename_symbol` could rewrite unrelated built-in calls. Built-in member names on an unknown receiver are now `fuzzy` (or no link, for a function local to another function). Indexes rebuild once.

### Live Changes, caller counts, diagrams

- Live Changes opens on the net result *since you last looked*, ranked by consequences: what needs attention plays, the rest is counted and opens on request. *PAiRS: Mark Changes Reviewed* starts again.
- Live Changes can be narrowed to a folder or module, and a long view starts by saying which modules changed.
- Live Changes follows the repository's other git worktrees, found automatically (`pairs.liveView.worktrees`, `pairs.liveView.maxWorktrees`).
- Live Changes shares the look of the Relations view: PAiRS toolbar, kind-colored nodes, relation-colored arrows with a legend.
- **Live Changes:** saves play as an animated, plain-language account of what changed in the code's structure (*PAiRS: Open Live Changes*), and are listed in the PAiRS panel. Recording to `.pairs/recordings/` with later replay is opt-in (`pairs.liveView.record`, off by default). Uses no model tokens.
- Caller and subtype counts above declarations (`pairs.codeLens.enabled`).
- *PAiRS: Export Diagram*: class diagram, call graph or module map as Mermaid.
- `class_diagram` tool and `pairs class_diagram` command.
- Integration tests that run inside VS Code (`npm run test:vscode`), and a Live Changes GIF in the README (`npm run record-demo`).

## 0.28.4

### Marketplace readiness

- Publisher is `ThalesoMilas` (Marketplace ID `ThalesoMilas.pairs`); repository, homepage and issue links point to `github.com/thalesomilas/PAiRS`.
- Manifest cleanup: removed the stale `repository.directory` from the root move; README badges and install steps use the new ID.
- Release docs: `VSCE_PAT` needs Marketplace → Manage scope for the `ThalesoMilas` publisher.

## 0.28.3

### Fixes and tests

- Module Map on a flat project (all files in one folder) lists that folder as a module instead of reporting 0 modules.
- Test coverage for Find Symbol, Show Menu, hover insight, and the Copilot Language Model Tools (registration, `pairs.disabledTools`, invocation).
- README: demo GIF of the main features.

## 0.28.2

### Robustness and polish

- A failing post-flush refresh (e.g. a busy database) no longer stops later incremental indexing.
- A folder whose index can't be opened no longer aborts activation for the other folders; you get one warning naming it.
- New "PAiRS" output channel logs index failures, lock skips and watcher errors. A file that fails to index (e.g. "database is locked" while a CLI indexes) is retried up to twice, silently.
- Clicking the status bar now opens a menu of PAiRS actions (new command "PAiRS: Show Menu") instead of re-indexing at once.
- The Module Map reuses one panel per folder, and ignores reveal requests outside the workspace.
- Changing workspace folders offers a "Reload Window" button; PAiRS commands are hidden from the Command Palette when no folder is open.
- Relations window: the busy spinner can no longer get stuck after a cursor move that resolves to nothing, and a late expand reply can no longer graft the previous symbol's nodes into a newly centered diagram.
- Relations window: "PAiRS: Show Relations" enables the setting at the level where it is overridden (workspace or folder) instead of always writing the user setting; changing `pairs.relations.depth` or `maxPerNode` applies immediately.
- Relations window: file links from the diagram are confined to the workspace, a deleted file shows a brief status-bar note instead of an error, and the first caret move after typing while the window was hidden is no longer ignored.
- Module Map: module names in cycle tooltips are HTML-escaped, and the page now has a nonce-based Content-Security-Policy like the Relations window.
- Hover: a query that finishes after the index changed no longer caches stale results; a link to a deleted file shows a short warning instead of an error.
- The `pairs` CLI launcher is rewritten only when its content changed, and each launcher file is handled on its own.
- Relations window: toolbar buttons have accessible labels and pressed states, status messages are announced politely, and keyboard focus uses the theme's focus border.

## 0.28.1

### Index precision (schema v12: existing indexes rebuild once on open)

- **Method calls no longer resolve "confirmed" onto an unrelated free function.** A call like `x.name()` used to count as resolved whenever exactly one workspace symbol was called `name`. So `workspaces.find(...)` on an Array became a confirmed call to a test helper `function find` in another file. Now a free-function target must live in a file the caller imports (a namespace call such as `import * as u` with `u.f()`). Otherwise the edge stays fuzzy. Calls to members (methods, fields, or anything nested in a type) are unchanged.
- **References from test files are flagged as test edges.** `Edge.test` used to be set only inside Rust test regions (`#[cfg(test)]`, `#[test]`), even though tools document it as "from test files". Now it's also set for every reference written in a test file (`*.test.ts`, `*_test.go`, `tests/`, …). `includeTests:false` on `impact`, `who_calls` and `diff_impact` now really hides test callers, and `module_map` no longer counts test-file imports as architecture dependencies.

### Relations window

- **New: a call diagram in the panel, like Source Insight's Relation Window.** It's off by default; turn it on with **PAiRS: Show Relations Window** or `pairs.relations.enabled`.
  - It draws the symbol under the cursor with its dependents on the left and its dependencies on the right: callers and callees, subtypes and users against supertypes, readers and writers against the type.
  - It follows the cursor, but not while you type, and can be pinned.
- Click a box to jump to the call site or declaration. Double-click to center on it, and **+N** to expand a level. There are back and forward buttons, a depth control, a fuzzy toggle, zoom and pan.
- It's colored by symbol kind and by relation. Recursion is marked, and test-only users are dimmed and ranked last.
- While the window is visible, it replaces the PAiRS hover section.
- It's cheap. Nothing runs while it's hidden, cursor moves are debounced, and a diagram takes one batched query per level and side, with per-node and total caps. On this repository a diagram took 25–70 ms. An index change only marks the diagram stale, so it never redraws under you.
- New settings: `pairs.relations.enabled`, `pairs.relations.depth` and `pairs.relations.maxPerNode`.

### Hover insight

- **New: a PAiRS section in the editor hover.** What it shows depends on the symbol you're hovering:
  - Functions and methods: callers (each link opens the call site) and callees.
  - Types: what the type extends or implements, its subtypes, what uses it, and its members.
  - Variables and fields: the declared type, plus readers and writers.
- It has its own look, so it's clearly from PAiRS:
  - Solid colored chips with white text mark the PAiRS block, the symbol's kind and each row (Callers, Calls, Subtypes, and so on). Those fixed colors are equally readable on light, dark and high-contrast themes.
  - Symbol names come with their Outline-view icon and the theme's own symbol color.
- Click a name to jump to it, or "+N more…" to open the full list in a peek view. Files you opened recently are listed first; that list lives in memory only and is never saved.
- It adds to VS Code's built-in hover and doesn't replace it, so no keybindings or commands change.
- It's cheap: it reads only direct edges from the existing index (about 1–2 ms per hover once warm) and caches the last result.
- New settings `pairs.hover.enabled` (default on, applied immediately), `pairs.hover.maxItems` and `pairs.hover.includeFuzzy`.

## 0.28.0

### Marketplace readiness, footprint

- **Smaller and faster to load.** Production bundles are minified: `dist/extension.js` and `dist/cli.js` drop from ~490 KB / ~510 KB to ~260 KB each. The `.vsix` ships only the two bundles, grammars, queries, icon and docs (it previously also carried CI files and a skill copy). CLI output is byte-identical to 0.27.
- **Lower idle memory.** After a full index, and 60 s after the last file-change flush, the extension now also releases the loaded tree-sitter grammars (the largest resident cost), not just the store caches. They reload lazily on the next index. Release never runs while an indexing operation is in flight.
- **Cheaper file watching.** The watcher rejects non-source files before any path or ignore-rule work.
- **Workspace Trust.** The extension declares limited support for untrusted workspaces: `diff_impact` (which runs `git`) is disabled there; everything else works. Virtual workspaces are declared unsupported (the index needs a local disk).
- Manifest: categories, keywords, homepage/bugs/repository (monorepo `directory`), gallery banner, shorter description.

### Build / CI

- **CI now runs.** The workflow lived in `PAiRS/.github/`, which GitHub ignores because the repository root is one level up; it moved to `.github/workflows/pairs-ci.yml` (typecheck, lint, tests and a CLI smoke test on Linux/macOS/Windows, plus a `.vsix` packaging job). `pairs-release.yml` publishes on a `pairs-v<version>` tag when `VSCE_PAT` / `OVSX_PAT` secrets exist.
- `package-lock.json` is tracked (CI uses `npm ci`, which needs it; it was git-ignored).
- **npm lifecycle fix.** The `install` and `postinstall` scripts ran on every `npm install`/`npm ci` (full build+test+package+`code --install-extension`, then writing launchers into `$HOME`). Renamed to `install:vscode`; `link-cli` / `unlink-cli` are now opt-in. The extension itself still links the CLI on activation.
- `npm run package` calls `vsce` directly with `--no-dependencies` and monorepo link bases; `vscode:prepublish` builds. Runtime libraries (`web-tree-sitter`, `zod`) are `devDependencies` because they are bundled.
- `fetch-grammars.mjs` builds the GDScript grammar on Windows (`npx` is `npx.cmd`).
- Tests: default timeout raised to 30 s for slow CI disks.
- Removed the committed `pairs-0.26.0.vsix`, a SQLite WAL file, local Claude settings and the `.code-workspace` file from version control; added `.gitattributes`, issue/PR templates, security policy, contributing guide and Dependabot config.

## 0.27.0

### Token cost (breaking CLI output changes)

- **CLI default output is now prose** (what `--naked` printed). `--json` prints compact JSON (no indentation); `--pretty` prints indented JSON. `--naked` is still accepted as a no-op. Scripts that parsed the old default JSON must add `--json`. Applies to `stats` (two prose lines by default) and `files` (one path per line; JSON is `{pattern, files: [path]}`). `query` stays JSON, compact unless `--pretty`.
- **Slim JSON shapes** (`--json`). Top-level keys per tool are unchanged, but records are slimmed:
  - symbols are `{name, qualified?, kind, file, line, endLine?, signature?, doc?, exported?}`; `id`, `fileId`, `parentId`, `lang`, `startLine` (now `line`), null/empty fields and `exported:false` are gone; `qualified` only when it differs from `name`.
  - dependants, callers and hierarchy nodes are flattened into the symbol (`{...symbol, depth, confidence?}`), `who_calls` items carry `refLine`/`confidence`/`test` only when non-default (no `{symbol, edge}` nesting).
  - `hasMore`/`nextOffset` appear only when more results exist; `truncated`, `hiddenTestEdges`, `capped` only when set; `total` is always present.
  - `module_map` rounds weights, trims per-module metrics and bounds its lists by `limit` (`more` reports what was dropped); `rename_symbol` sites are `{file, line, confidence?}`.
- **Bounded lists.** Lower defaults: impact/diff_impact/hierarchy/file_deps 25, who_calls/grep_symbols/analyze 20. Every truncated list ends with `… +N more (pass limit=M)`. CLI gained `--limit`, `--offset`, `--depth` for every tool that has the field. List rows for impact/who_calls/hierarchy/analyze no longer repeat signatures; callers are cited at the call site.
- **Empty index is explicit.** With zero indexed files every tool (and `stats`) answers with one line telling you to run `pairs index`, instead of "No symbol named X".
- `context_pack` no longer clusters the whole module graph per call (new `moduleNeighbours` query, same results); `impact` walks stop at 5000 nodes and report `capped`.
- Tool descriptions and field docs cut by about half (shipped with every Copilot request); Claude Code skill rewritten and shortened.

### Windows + WSL

- **`pairs` in WSL on a Windows-held index no longer dies with `disk I/O error` and a stack.** SQLite's WAL `-shm` cannot be shared across the 9p/drvfs boundary while the other side has the index open. Query commands (all code tools, `stats`, `query`, `files`) now fall back to a read-only snapshot (`immutable=1` on the live file, else a temp copy of `index.db` + `-wal`), print one `pairs: index is in use by another OS/process ...` line, skip auto-refresh, never checkpoint, and delete any temp copy on exit. `index` / `watch` print one line explaining the situation and exit 1. A schema-version mismatch with the running extension is reported in one line (a snapshot cannot be upgraded). Any other open failure is one `pairs: cannot open the index at ...` line. Writes in WSL still work when no Windows process has the index open.

## 0.24.0

- Code-graph index (symbols, calls, imports, type hierarchies) for C, C++, Python, JavaScript, TypeScript, Java, Go, Ruby, Dart, Rust, CSS, HTML, GDScript.
- VS Code Language Model Tools for Copilot agent mode: `find_symbol`, `get_symbol`, `outline`, `grep_symbols`, `impact`, `hierarchy`, `who_calls`, `file_deps`, `module_map`, `analyze`, `rename_symbol`, `diff_impact`, `context_pack`.
- Standalone `pairs` CLI sharing the same SQLite index as the extension.
- Auto-generated Claude Code skill, synced from the CLI.
- Module map webview showing subsystems, cycles, and drift.
