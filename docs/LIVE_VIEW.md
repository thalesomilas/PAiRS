# Live View: design

Status: **phases 0–4 implemented**, and **steps 1–3 of section 9** (net view,
ranking, git worktrees). Both are exercised inside VS Code by `test/vscode/`.
Open: phase 5 (git replay, HTML export) and steps 4–6 of section 9.

## Goal

While code is being written, by an agent or a person, show the developer what is
changing in the structure of the program, so they can follow it without reading
a diff.

- **Cinematic:** changes appear as a paced, animated sequence on a stage.
- **Plain:** full sentences and labelled arrows. No `CALLS`, `+3 −1` or
  "fuzzy" in the main view.
- **Replayable and recordable:** by preference. Recording to disk is **off by
  default**.
- **No model tokens:** everything comes from the local parser and index.

Non-goals: explaining *why* a change was made (that needs a model, or the
author's own comments), identifying *which* agent made it (a file watcher cannot
tell), and showing text before it is saved to disk.

## 1. What exists

| Piece | File |
|---|---|
| Capture: batch snapshots, body hashes, parse-error hold, rename pairing | `src/core/live/capture.ts` |
| Sentences | `src/core/live/narrate.ts` |
| Layout and playable scenes | `src/core/live/stage.ts` |
| Animated player page | `src/core/live/playerHtml.ts` |
| Recording format and retention | `src/core/live/recording.ts` |
| Quiet-period grouping of saves | `src/core/live/channel.ts` |
| Ranking by consequences, one small picture per item | `src/core/live/rank.ts` |
| Summary over several sources | `src/core/live/review.ts` |
| Worktree discovery and watching | `src/platform/gitWorktrees.ts`, `src/core/live/worktrees.ts` |
| Panel, settings, commands | `src/adapters/vscode/liveView.ts` |
| *Live Changes* list in the PAiRS panel | `src/adapters/vscode/activityView.ts` |

Differences from the design below:

- "owns" / "keeps" (composition, aggregation) arrows are not shown yet.
- Large bursts are capped (150 changed items, 300 relations, 12 boxes) instead
  of summarised by module; waiting scenes play faster instead of being merged.
- Small additions are grouped into one sentence, without an expand control.
- The data model in `capture.ts` supersedes section 4 (links carry the index edge
  kind; scenes also list files still being written).
- Recording headers do not store the git commit.

## 2. Can we replay from the database alone?

**No.** The database holds only the current state of the code:

- Re-indexing a file deletes its symbols and edges and inserts new ones
  (`applyExtraction` in `sqliteCodeStore.ts`). Nothing keeps the old rows.
- Symbol ids change on every re-parse.
- `File` stores a hash, not the source text.
- The index is disposable: a schema change drops and rebuilds it.

So history has to be **captured at the moment of change**, as an event log. Each
event must be self-contained: replay reads the log only, never the database,
because by then the database describes a later program.

| Source of history | Granularity | Needs recording on? | Use |
|---|---|---|---|
| In-memory buffer | every save | no | "replay what just happened"; lost on window close |
| Recording file | every save | yes | replay later, share |
| Git history, re-indexed into a temporary store | per commit | no | replay a past branch or PR (later phase) |

## 3. What the developer sees

A webview panel, openable beside chat or the editor.

```
┌──────────────────────────────────────────────────────────────┐
│ ● Live            auth/session.ts                  ⚙  ⏺ off  │
├──────────────────────────────────────────────────────────────┤
│                   ┌─────────────┐                            │
│                   │  BaseStore  │                            │
│                   └──────▲──────┘                            │
│                          │ is a kind of                      │
│   ┌──────────┐    ┌──────┴───────┐ keeps many  ┌─────────┐   │
│   │  login   ├───►│ SessionStore ├────────────►│ Session │   │
│   └──────────┘uses│    NEW       │             └─────────┘   │
│                   └──────────────┘                           │
├──────────────────────────────────────────────────────────────┤
│ New class SessionStore, a kind of BaseStore.                 │
│ "Holds active sessions in memory."        (from its comment) │
├──────────────────────────────────────────────────────────────┤
│ ⏮  ⏸  ⏭   ●──●──●──◉──○──○    1×    3 of 6    Catch up ⏩    │
└──────────────────────────────────────────────────────────────┘
```

### Scenes

A **scene** is one burst of work: all changes until the files are quiet for about
2 seconds. A scene plays as a few **beats**, in the order a person would explain
them:

1. Where: the file or files, with a one-line headline.
2. What is new: types first, then functions and methods.
3. How it connects: inherits, contains, calls.
4. What changed in existing code.
5. What went away.
6. Who may be affected: "3 places that this edit did not change still call `login`,
   which was removed." The wording says whether it was removed, renamed or re-signed.

### Making it readable

| Index fact | Shown as |
|---|---|
| `EXTENDS` | "is a kind of" |
| `IMPLEMENTS` | "follows the contract of" |
| composition / aggregation (class diagram analysis) | "owns" / "keeps" ("keeps many") |
| `CALLS` | "uses" on the arrow, "now calls …" in the caption |
| fuzzy edge | dashed arrow, "probably calls" |
| removed `a calls b` and added `a calls c` | one sentence: "`a` now calls `c` instead of `b`" |

Rules:

- Captions come from fixed templates, filled with names. No model involved.
- For an edit inside a body, `edits.ts` compares the old and new lines of that
  symbol and says what differs ("It now stops early when “a” is missing."), with
  up to 8 of the changed lines below. Simple conditions are put in words, others
  are quoted. If it cannot tell, it says less.
- Old source is kept in memory only. Recordings hold no source code.
- If a symbol has a doc comment, quote its first sentence and label it as the
  author's comment. Never invent a purpose.
- Group small things: "adds 7 helper functions" with an expand control.
- At most about 12 boxes on the stage. Neighbours that did not change are dimmed
  and shown only to give context.
- Every colour has a second cue (label or line style).
- Every box is clickable: open the code at that symbol.
- The text below the diagram can be resized (drag the bar above it, double-click to
  reset) and minimized to one line (▾). The sizes are remembered.

### Motion and pacing

- New boxes grow in (green, "NEW"), changed ones pulse (amber), removed ones fade
  out (red, struck through). New arrows draw themselves from source to target.
- The view pans and zooms to the part being discussed. Boxes already on stage
  keep their positions, so the picture does not jump between beats.
- A beat lasts about 1.5–3 s, longer for longer captions.
- If changes arrive faster than they play, the view shortens beats, then merges
  waiting scenes into a summary. **Catch up** jumps to the present.
- Pause on hover. Keyboard: space, ← →. With reduced motion enabled, beats become
  still frames.

Implementation: plain SVG with CSS transitions and the Web Animations API, a
small fixed layout (parents above, callers left, collaborators right), strict
CSP, no new runtime dependency.

## 4. Data model

```ts
interface Scene {
  v: 1;
  id: string;
  at: number;                 // epoch ms
  files: { path: string; status: 'added' | 'changed' | 'removed' }[];
  nodes: SceneNode[];         // changed symbols plus a few unchanged neighbours
  links: SceneLink[];
  affected: { symbol: string; callers: number }[];  // computed at capture time
}

interface SceneNode {
  key: string;                // "kind file qualified": stable across re-parses
  name: string;
  kind: string;
  file: string;
  line: number;
  state: 'added' | 'changed' | 'removed' | 'context';
  signature?: { before?: string; after?: string };
  doc?: string;               // first sentence only
}

interface SceneLink {
  from: string;
  to: string;
  relation: 'inherits' | 'implements' | 'owns' | 'keeps' | 'calls' | 'uses';
  many?: boolean;
  state: 'added' | 'removed' | 'context';
  uncertain: boolean;
}
```

Captions are **not** stored. They are generated at play time, so wording can
improve and old recordings benefit.

## 5. Capture pipeline

```
watcher → WatchQueue ──► snapshot before ──► index ──► snapshot after
                                                            │
             player ◄── buffer ◄── scene builder ◄── diff ──┘
                          │
                          └─► recorder (only if recording)
```

### Capture rules

1. **Edits inside a function body are invisible** unless they change a relation.
   The database cannot help: it has no old text, and the file is already
   overwritten when the watcher fires. Keep an in-memory map of
   `symbol key → body hash`, seeded after the initial index and updated after
   each save. A changed hash gives the `changed` state. Signature changes can be
   read from the `signature` column before and after.
2. **Cross-file links can be missed.** Indexing one file can resolve references
   written in another. Snapshot the whole batch once before and once after, and
   include edges that *point into* the batch's files, not only out of them. This
   needs an `onFlushStart(changed, removed)` hook on `WatchSink`.
3. **A rename looks like delete plus add.** Pair a removed and an added symbol of
   the same kind in one scene when their bodies match apart from the name, and
   say "renamed". When unsure, report delete plus add.
4. **Half-written files** parse badly and would show false removals. If a file
   has `parseError`, hold its changes until the next clean parse and show
   "still being written".
5. **Large bursts** (branch switch, code generation, formatter run): above a
   threshold, show one summary scene by module and skip animation.
6. **Noise:** moving lines changes nothing structural and must produce no scene.

### Layering (G1, G4)

- `core/live/capture.ts`: diffs a burst of saves into a scene.
- `core/live/narrate.ts`: scene → beats and captions. Pure, snapshot-testable.
- `core/live/recording.ts`: serialise, parse, version, retention. File access
  injected.
- `core/live/playerHtml.ts`: the webview page.
- `adapters/vscode/liveView.ts`: panel, settings, commands.

## 6. Recording and replay

### Preferences

| Setting | Default | Meaning |
|---|---|---|
| `pairs.liveView.enabled` | **`false`** | collect scenes. Off until turned on with *Enable Live Changes* (or by opening the panel); takes effect at once |
| `pairs.liveView.record` | **`false`** | write scenes to disk |
| `pairs.liveView.bufferScenes` | `100` | scenes kept in memory for instant replay; `0` disables |
| `pairs.liveView.maxRecordingMB` | `50` | total size; oldest sessions are deleted first |
| `pairs.liveView.speed` | `1` | playback speed |

Commands: *Enable Live Changes*, *Disable Live Changes*, *Open Live View*, *Start Recording*, *Stop Recording*, *Replay
Recording…*, *Save Recent Changes as Recording*, *Delete Recordings*.

While recording, show a red indicator in the panel and the status bar.
`record` is read at user or workspace scope; a repository's checked-in settings
should not be able to switch it on, so declare it with `"scope": "machine"` or
check the setting's origin.

### Format

One JSON Lines file per session: `.pairs/recordings/<ISO date>.jsonl`.

- Line 1: header (`v`, start time, git commit if available).
- Each later line: one `Scene`.
- Appending is cheap and survives a crash; a broken last line is skipped.
- It is separate from `index.db`, so rebuilding the index keeps recordings.
  (Confirm that every rebuild path leaves the folder alone.)
- `.pairs/` already ignores itself in git.

### What gets stored

Names, signatures, file paths, line numbers and first doc sentences. **No source
code.** These can still reveal private details, so say so when recording is first
switched on. Storing snippets, to show code during replay, would be a separate
opt-in, also off.

### Replay

- Same player, fed from a file. A banner says **Replay**, with the date.
- Play, pause, step, scrub, speed.
- "Open code" looks the symbol up in the *current* index. If it is gone, say
  "no longer exists" instead of opening a wrong line.
- Live changes keep buffering during replay; a badge shows how many are waiting.

## 7. Phases

Effort figures are rough estimates.

| Phase | Delivers | Effort |
|---|---|---|
| 0 | Contribute the existing tree view in `package.json` | done |
| 1 | Correct capture: batch snapshots, body hashes, parse-error hold, scene grouping | done |
| 2 | Narration templates with tests | done |
| 3 | Animated stage and player controls, live and in-memory replay | done |
| 4 | Recording to disk, replay picker, retention | done |
| 5 | Later: replay from git history; export as a self-contained HTML file | 2–4 days |

Phase 2 is useful on its own: plain sentences in the existing tree view.

## 8. Testing

- Capture: fixture project, edit files, assert the scene (including body-only
  edit, cross-file resolution, half-written file, delete).
- Narration: snapshot tests of captions.
- Recording: round trip, truncated line, unknown version, retention, and
  **nothing written when `record` is false**.
- Player: pure timeline logic unit-tested; appearance checked by hand in VS Code,
  light, dark and reduced motion.
- Performance: capture adds under 50 ms per saved file on this repository
  (a target, not yet measured).

## 9. What to look at: net view, ranking, sources

Playing every save of an agent session buries the developer. The panel therefore
opens on a **summary of what matters**, and playback of every save is one of the
choices, not the default.

```
Source: [All sources ▾]  Compare: [since I last looked ▾]      [✓ Mark reviewed]
⚠ 2 need attention
   agent (feature-auth)  login          signature changed, 3 unchanged callers
   main checkout (main)  src/ui now depends on src/db    new dependency between modules
▸ 5 structural changes
▸ 41 details (28 in tests)
```

### 9.1 Net result, not activity

The picture is the difference between a **baseline** and the code now. A helper
that was added, renamed and deleted again does not show.

| Choice | Baseline |
|---|---|
| since I last looked (default) | the last *Mark reviewed*, else the session start |
| since the session started | the index when PAiRS started watching |
| every save | no baseline: each burst plays, as in section 3 |

For each file, the tracker keeps what it held the first time it changed after a
baseline. Baselines live in memory: reloading the window starts a new session.

### 9.2 Ranked by consequences

| Level | Contains | Shown |
|---|---|---|
| Needs attention | a function or method removed, renamed or re-signed while unchanged code calls it; a new dependency between modules, saying if it closes a cycle; changed inheritance of an existing type outside tests | listed and played |
| Structure | new types, new exported functions, exported ones changed with no known caller, new calls across files | counted; listed and played on request |
| Detail | private helpers, edits inside bodies, members of new types, anything in tests (except breakage) | counted; listed on request |

Every item states why it is where it is, and nothing is dropped silently: lists
are capped at 200 per level and the rest is counted.

### 9.3 Small pictures

An item draws the change and its direct neighbours, at most **7 boxes**, and says
how many neighbours it left out.

### 9.3a Scope and overview

- A selector narrows the summary and what plays to one folder or module.
- From 20 items on, spread over more than one module, the summary starts with a
  list of those modules and their counts; clicking one narrows to it.
- A new dependency between modules belongs to both ends.
- What is outside the scope is counted, with how much of it needs attention.
- *Mark reviewed* is hidden while a scope is set, because it marks everything.

### 9.4 Sources: the folder and other worktrees

- Worktrees of an open repository are found by reading git's metadata files (the
  information of `git worktree list`, without running git, which honours
  repository configuration that can execute commands). A listed folder is only
  read if its `.git` file points back to that metadata.
- Watching starts the first time the panel opens, only in a trusted workspace.
  New worktrees are picked up without a reload.
- Each gets its own index under the opening folder's `.pairs/worktrees/<name>/`,
  seeded from the folder's index. Nothing is written into the worktree. The
  index is removed when the worktree or the window goes.
- The source selector shows all of them, or one. Items carry the worktree and
  branch. Recordings of worktree changes go to the opening folder.
- `pairs.liveView.worktrees` (default on) and `pairs.liveView.maxWorktrees`
  (default 4). Past the limit the most recently used are watched, a newly added
  one may replace one with no activity, and the panel names those left out.

### 9.5 Limits

- These are fixed rules, not understanding: a flipped condition ranks as a detail.
- Links PAiRS only matched by name never raise an item to attention by
  inheritance or modules, and are worded "probably".
- A compatible signature change (a new optional parameter) is still flagged.
- Callers that were edited too are not counted as unchanged.
- Changes made in a worktree before the panel was first opened are not shown.
- Comparing against `main`, or a branch with no worktree, is not built.
- The rules have not yet been tuned against a recorded real agent session.

### 9.6 Build order

| Step | Delivers | State |
|---|---|---|
| 1 | Net changes, baselines, *Mark reviewed* | done |
| 2 | Ranking, summary, small pictures | done |
| 3 | Source selector, automatic worktree discovery | done |
| 4 | Scope filter (folder, module); module overview for big changes | done |
| 5 | Warn when two worktrees edit the same symbol | open, 2–3 days |
| 6 | Compare against `main` or a branch without a worktree (index from git) | open, 3–4 days |

## 10. Open decisions

| Question | Proposal |
|---|---|
| Panel location | Editor-area webview, movable; the tree view stays in the PAiRS panel |
| Open automatically when changes start? | No; offer a status bar hint |
| Video export | Not planned; use a screen recorder |
| Optional model-written summaries | Not in this design, since it costs tokens |
