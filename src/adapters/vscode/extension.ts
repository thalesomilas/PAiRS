/**
 * VS Code extension shell. Everything that imports
 * `vscode` lives in `src/adapters/vscode/` (R10 — enforced by eslint
 * no-restricted-imports); everything below the adapter boundary is the same
 * editor-agnostic core the CLI uses, so the extension host and headless CLI
 * share one store and indexer.
 *
 * On activation it: opens the workspace's `.pairs/index.db` SQLite store, indexes
 * the workspace, registers the code tools as VS Code Language Model Tools
 * (Copilot agent mode calls them in-process against the open store), writes
 * Claude Code skill files into the workspace so Claude drives the `pairs` CLI
 * directly, shows a status bar (index freshness + fuzzyRate), and registers
 * `pairs.reindex` / `pairs.findSymbol` commands.
 *
 * Trimmed from vendor/reference-indexer/src/integration/*: no memory tools, no
 * chat participant, no embeddings — code graph only.
 */

import { antiPatternsPerModule, atlas } from '../../core/analyze/atlas';
import { fileChurn } from '../../platform/gitChurn';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ParserRegistryImpl, fileQuerySource } from '../../core/indexer/parserRegistryImpl';
import { ExtractorImpl } from '../../core/indexer/extractorImpl';
import { IndexerImpl } from '../../core/indexer/codeIndexerImpl';
import {
  createWorkspaceFilter,
  nodeListWorkspaceFiles,
  nodeReadFile,
  nodeStatFile,
  type WorkspaceFilter,
} from '../../core/indexer/nodeFsDeps';
import { langForPath } from '../../core/indexer/parserRegistry';
import { WatchQueue } from '../../core/indexer/watchQueue';
import { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { nodeSqlDriver } from '../../store/graph/sqliteDriver';
import type { CodeStore } from '../../store/graph/codeStore';
import type { Indexer } from '../../core/indexer/codeIndexer';
import type { IndexStats } from '../../core/indexer/types';
import { moduleMap } from '../../core/analyze/moduleMap';
import { renderCoverage, staticCoverage } from '../../core/analyze/coverage';
import { moduleMapHtml } from '../../core/analyze/moduleMapHtml';
import { createExecutors } from '../../core/tools/executors';
import { collectDiffHunks } from '../../platform/gitDiff';
import { withIndexLock } from '../../platform/indexLock';
import { ensurePairsDir, markRefreshed, startHeartbeat } from '../../platform/pairsDir';
import { gitWorktreeInfo } from '../../platform/workspaceRoot';
import { AGENT_TOOL_NAMES, codeToolSchemas } from '../../core/tools/tools';
import type { CodeToolInput, CodeToolName } from '../../core/tools/tools';
import { registerCallerLens } from './callerLens';
import { ensureCliLinked } from './cliLink';
import { EXPORT_COMMAND, registerDiagramExport } from './diagramExport';
import { registerInsightHover } from './hover';
import { LIVE_COMMANDS, registerLiveView } from './liveView';
import { registerRelationsView } from './relationsView';
import { writeSkillFiles, type SkillLocation } from './skills';
import { routeToFolder } from './folderRouting';

interface Workspace {
  root: string;
  /** The vscode.WorkspaceFolder's name — used to target this workspace from a
   * command's quick-pick; tool calls are routed by path (./folderRouting). */
  name: string;
  pairsDir: string;
  store: CodeStore;
  indexer: Indexer;
  parsers: ParserRegistryImpl;
  /** Same exclusion rules as the full-index walker (gitignore, nested repos, SKIP_DIRS). */
  filter: WorkspaceFilter;
  /**
   * Last computed IndexStats. stats() is several full COUNT scans, so it is
   * recomputed only after a fullIndex or a watcher flush — switching editors
   * just re-renders from this cache.
   */
  stats?: IndexStats;
  /** Indexing operations in flight; memory is only released when this is 0. */
  busy: number;
}

/** Drop the store's caches and loaded grammars this long after the last watcher flush. */
const IDLE_RELEASE_MS = 60_000;

/**
 * Give back what an idle workspace does not need: the store's statement/symbol
 * caches and every loaded tree-sitter grammar (the wasm heaps are the biggest
 * resident cost; C++ alone is several MB). Both reload lazily on the next
 * index/query. Never runs while an index operation is in flight — disposing a
 * grammar mid-parse would free memory the parser is still using.
 */
function releaseMemory(ws: Workspace): void {
  if (ws.busy > 0) return;
  ws.store.releaseCaches();
  ws.parsers.dispose();
}

/** Run an indexing operation, marking the workspace busy for its duration. */
async function whileBusy<T>(ws: Workspace, op: () => Promise<T>): Promise<T> {
  ws.busy++;
  try {
    return await op();
  } finally {
    ws.busy--;
  }
}

let statusBar: vscode.StatusBarItem | undefined;
/** The "PAiRS" log channel; created on activation. */
let log: vscode.LogOutputChannel | undefined;
/** Per-folder watch queues; deactivate awaits their pending flushes. */
const watchQueues: WatchQueue[] = [];
/** One module-map panel per workspace folder name. */
const moduleMapPanels = new Map<string, vscode.WebviewPanel>();
// Module-level so reindex()/rebuildIndex() (which act on one Workspace) can
// still refresh the combined status bar without threading the full array
// through every call site — mirrors the existing statusBar module-level.
let allWorkspaces: Workspace[] = [];
/** Drops the insight hover cache and marks the Relations diagram stale; set once both are registered. */
let invalidateInsight: () => void = () => {};

/**
 * A fresh linked git worktree has no index. Seed it from the main worktree's
 * (a consistent VACUUM INTO snapshot) so the activation reindex only re-parses
 * files that actually differ. Best effort — never blocks activation.
 */
function seedFromMainWorktree(root: string, dbPath: string): void {
  try {
    if (fsSync.existsSync(dbPath)) return;
    const info = gitWorktreeInfo(root);
    if (info.kind !== 'linked' || !info.mainRoot) return;
    const mainDb = path.join(info.mainRoot, '.pairs', 'index.db');
    if (!fsSync.existsSync(mainDb)) return;
    SqliteCodeStore.snapshot(mainDb, dbPath, nodeSqlDriver);
  } catch {
    for (const suffix of ['', '-wal', '-shm']) fsSync.rmSync(dbPath + suffix, { force: true });
  }
}

async function openWorkspace(folder: vscode.WorkspaceFolder, extensionPath: string): Promise<Workspace> {
  const root = folder.uri.fsPath;
  // `.pairs/` ignores itself (`.pairs/.gitignore` = `*`): the user's own
  // .gitignore is never edited, so no checkout is dirtied.
  const pairsDir = ensurePairsDir(root);
  const dbPath = path.join(pairsDir, 'index.db');
  seedFromMainWorktree(root, dbPath);
  // Bundled next to dist/extension.js by scripts/fetch-grammars.mjs.
  const grammarsDir = path.join(extensionPath, 'dist', 'grammars');
  const queriesDir = path.join(extensionPath, 'dist', 'queries');
  const store = await SqliteCodeStore.open(dbPath, nodeSqlDriver);
  const parsers = new ParserRegistryImpl(grammarsDir, fileQuerySource(queriesDir));
  const indexer = new IndexerImpl({
    store,
    parsers,
    extractor: new ExtractorImpl(),
    listWorkspaceFiles: nodeListWorkspaceFiles(root),
    readFile: nodeReadFile(root),
    statFile: nodeStatFile(root),
  });
  return { root, name: folder.name, pairsDir, store, indexer, parsers, filter: createWorkspaceFilter(root), busy: 0 };
}

/** Recompute (and cache) one workspace's stats. Call after a fullIndex or watcher flush only. */
async function recomputeStats(ws: Workspace): Promise<void> {
  try {
    ws.stats = await ws.indexer.stats();
  } catch {
    ws.stats = undefined;
  }
}

/**
 * Combined status bar across every open workspace folder. Prefers the active
 * editor's folder's own stats when determinable (vscode.workspace.
 * getWorkspaceFolder), since that's what the user is actually looking at;
 * falls back to aggregating (summing) stats across all open workspaces
 * otherwise — kept simple rather than trying to track "the last-focused
 * folder" independent of the editor. Renders from each workspace's cached
 * stats; only a workspace with no cache yet pays for a stats() call.
 */
async function refreshStatus(workspaces: Workspace[]): Promise<void> {
  if (!statusBar) return;
  try {
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    const activeFolder = activeUri ? vscode.workspace.getWorkspaceFolder(activeUri) : undefined;
    const activeWs = activeFolder ? workspaces.find((w) => w.name === activeFolder.name) : undefined;

    for (const w of workspaces) if (w.stats === undefined) await recomputeStats(w);

    if (activeWs?.stats) {
      const stats = activeWs.stats;
      const pct = (stats.fuzzyRate * 100).toFixed(0);
      statusBar.text = `$(symbol-structure) pairs[${activeWs.name}] ${stats.symbols} sym · ${pct}% fuzzy`;
      statusBar.tooltip = `PAiRS code index — ${activeWs.name}\n${stats.files} files · ${stats.symbols} symbols · ${stats.edges} edges\nfuzzyRate ${pct}% · resolvableMisses ${stats.resolvableMisses}\nClick for PAiRS actions`;
    } else {
      const allStats = workspaces.map((w) => w.stats).filter((s): s is IndexStats => s !== undefined);
      if (allStats.length === 0) throw new Error('index not available yet');
      const totals = allStats.reduce(
        (acc, s) => ({
          files: acc.files + s.files,
          symbols: acc.symbols + s.symbols,
          edges: acc.edges + s.edges,
          resolvableMisses: acc.resolvableMisses + s.resolvableMisses,
        }),
        { files: 0, symbols: 0, edges: 0, resolvableMisses: 0 }
      );
      const totalEdgesForFuzzy = allStats.reduce((s, x) => s + x.edges, 0);
      const fuzzyWeighted = allStats.reduce((s, x) => s + x.fuzzyRate * x.edges, 0);
      const pct = totalEdgesForFuzzy > 0 ? ((fuzzyWeighted / totalEdgesForFuzzy) * 100).toFixed(0) : '0';
      const label = workspaces.length > 1 ? `${workspaces.length} folders · ` : '';
      statusBar.text = `$(symbol-structure) pairs ${label}${totals.symbols} sym · ${pct}% fuzzy`;
      statusBar.tooltip = `PAiRS code index (${label}combined)\n${totals.files} files · ${totals.symbols} symbols · ${totals.edges} edges\nfuzzyRate ${pct}% · resolvableMisses ${totals.resolvableMisses}\nClick for PAiRS actions`;
    }
  } catch (err) {
    statusBar.text = '$(warning) pairs: not indexed';
    statusBar.tooltip = `${String((err as Error).message)}\nClick for PAiRS actions`;
  }
  statusBar.show();
}

/**
 * Full index under the cross-process lock (a CLI or another window may be
 * indexing the same root). `wait:false` — used at activation — skips when
 * someone else holds the lock; the status bar still refreshes from whatever
 * the other indexer has written. Always ends by recomputing the cached stats
 * and dropping the store's in-memory caches (the extension host is long-lived).
 */
async function runLockedFullIndex(ws: Workspace, title: string, wait: boolean, resetFirst = false): Promise<void> {
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, async () => {
    await whileBusy(ws, async () => {
      const r = await withIndexLock(
        ws.pairsDir,
        async () => {
          if (resetFirst) await ws.store.reset();
          await ws.indexer.fullIndex(ws.root);
          markRefreshed(ws.pairsDir);
        },
        { wait }
      );
      if (r.skipped) {
        log?.info(`[${ws.name}] full index skipped: another indexer holds the lock.`);
        void vscode.window.setStatusBarMessage(`PAiRS: another indexer is running on ${ws.name}; using its index.`, 5000);
      }
      await recomputeStats(ws);
    });
    invalidateInsight();
    releaseMemory(ws);
  });
  await refreshStatus(allWorkspaces);
}

/** Manual `pairs.reindex`: waits for any other indexer rather than silently doing nothing. */
async function reindex(ws: Workspace, wait = true): Promise<void> {
  await runLockedFullIndex(ws, `PAiRS: indexing ${ws.name}…`, wait);
}

/**
 * `pairs.rebuildIndex`: a plain reindex short-circuits unchanged files (mtime/
 * size/hash) and often writes nothing at all, so it can't recover from a
 * corrupted or stale-shaped store. This drops every table and reparses the
 * whole workspace from scratch.
 */
async function rebuildIndex(ws: Workspace): Promise<void> {
  await runLockedFullIndex(ws, `PAiRS: rebuilding index for ${ws.name}…`, true, true);
}

/**
 * In-process Language Model Tools for Copilot agent mode,
 * registered via vscode.lm.registerTool against the extension's already-open
 * store. Names/schemas
 * come from package.json's languageModelTools block, generated from
 * core/tools/tools.ts by scripts/sync-lm-tools.mjs.
 */
/** Upper bound on a file read for a preview excerpt — see the CLI's twin. */
const MAX_PREVIEW_READ_BYTES = 1024 * 1024;

/**
 * Builds one Executors object per open workspace folder, keyed by the
 * folder's vscode name, so a tool invocation can dispatch to the right
 * folder's store without changing createExecutors' single-workspace contract.
 */
function buildExecutorsByFolder(workspaces: Workspace[]): Map<string, ReturnType<typeof createExecutors>> {
  const byFolder = new Map<string, ReturnType<typeof createExecutors>>();
  for (const ws of workspaces) {
    /**
     * Preview reader for find_symbol. Size-capped so a generated or
     * minified file can't cost megabytes to produce a three-line excerpt, and
     * null on any failure — a preview is an optimisation and must never be a
     * reason for the tool itself to fail.
     */
    const readSource = (rel: string): string | null => {
      try {
        const abs = path.join(ws.root, rel);
        if (fsSync.statSync(abs).size > MAX_PREVIEW_READ_BYTES) return null;
        return fsSync.readFileSync(abs, 'utf8');
      } catch {
        return null;
      }
    };
    // impact `changes` needs git; the pure core must not shell out itself, so the
    // adapter injects it here exactly as the CLI does.
    byFolder.set(
      ws.name,
      createExecutors({
        store: ws.store,
        root: ws.root,
        readSource,
        // git log honours repo config, so only in a trusted folder.
        churn: async () => (vscode.workspace.isTrusted ? fileChurn(ws.root) : new Map()),
        collectDiff: async (src) => {
          // `git diff` honours repo-local config (e.g. core.fsmonitor) that can
          // run arbitrary commands, so it must not run in an untrusted folder.
          if (!vscode.workspace.isTrusted) {
            throw new Error('impact `changes` runs git in the workspace; trust this workspace (Workspaces: Manage Workspace Trust) to use it.');
          }
          return collectDiffHunks(ws.root, src);
        },
      })
    );
  }
  return byFolder;
}

/**
 * Each `pairs_<name>` tool is registered exactly once (vscode.lm.registerTool
 * allows only one registration per name), regardless of how many workspace
 * folders are open. Dispatch to the right folder's executor happens inside
 * the single invoke() by the call's `path`/`pathPrefix` (./folderRouting),
 * defaulting to the first/only open folder to match the single-root behavior.
 */
export function registerLmTools(workspaces: Workspace[]): vscode.Disposable[] {
  const executorsByFolder = buildExecutorsByFolder(workspaces);
  const disabled = new Set(vscode.workspace.getConfiguration('pairs').get<string[]>('disabledTools', []));
  const disposables: vscode.Disposable[] = [];
  for (const toolName of AGENT_TOOL_NAMES) {
    if (disabled.has(toolName)) continue;
    const schema = codeToolSchemas[toolName];
    disposables.push(
      vscode.lm.registerTool(`pairs_${toolName}`, {
        invoke: async (options) => {
          try {
            const parsed = schema.input.parse(options.input) as CodeToolInput<CodeToolName>;
            const { folder, input } = routeToFolder(workspaces, parsed, (abs) => fsSync.existsSync(abs));
            const exec = executorsByFolder.get(folder.name)![toolName] as (i: CodeToolInput<CodeToolName>) => Promise<string>;
            const text = await exec(input);
            return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(text)]);
          } catch (err) {
            return new vscode.LanguageModelToolResult([
              new vscode.LanguageModelTextPart(`Error: ${(err as Error).message}`),
            ]);
          }
        },
      })
    );
  }
  return disposables;
}

/**
 * Resolves which Workspace a command should act on. Single-folder case is
 * unchanged (no prompt); with 2+ folders open, asks via quick-pick and
 * returns undefined if the user cancels — commands must not silently fall
 * back to "all" or "first" in that case, they're single-workspace-scoped by
 * user choice.
 */
async function pickWorkspace(workspaces: Workspace[]): Promise<Workspace | undefined> {
  if (workspaces.length <= 1) return workspaces[0];
  const pick = await vscode.window.showQuickPick(
    workspaces.map((w) => ({ label: w.name, description: w.root, ws: w })),
    { placeHolder: 'PAiRS: choose a workspace folder' }
  );
  return pick?.ws;
}

/** Quick-pick symbol search over the store's lookup(). */
export async function findSymbol(ws: Workspace): Promise<void> {
  const name = await vscode.window.showInputBox({ prompt: 'PAiRS: find symbol by name (bare or qualified)' });
  if (!name) return;
  const hit = await ws.store.lookup(name);
  const syms = Array.isArray(hit) ? hit : hit.candidates;
  if (syms.length === 0) {
    void vscode.window.showInformationMessage(`No symbol named "${name}".`);
    return;
  }
  const pick = await vscode.window.showQuickPick(
    syms.map((s) => ({ label: s.qualified || s.name, description: `${s.kind}  ${s.file}:${s.startLine}`, sym: s })),
    { placeHolder: `${syms.length} match(es) for "${name}"` }
  );
  if (!pick) return;
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(ws.root, pick.sym.file)));
  const editor = await vscode.window.showTextDocument(doc);
  const line = Math.max(0, pick.sym.startLine - 1);
  editor.selection = new vscode.Selection(line, 0, line, 0);
  editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenter);
}

/** Status-bar click target: a quick pick of PAiRS actions (nothing runs until the user chooses). */
export async function showMenu(): Promise<void> {
  const items: Array<vscode.QuickPickItem & { run: () => Thenable<unknown> | void }> = [
    { label: '$(refresh) Re-index', description: 'Update the index from changed files', run: () => vscode.commands.executeCommand('pairs.reindex') },
    { label: '$(trash) Rebuild index from scratch', description: 'Drop the index and re-parse everything', run: () => vscode.commands.executeCommand('pairs.rebuildIndex') },
    { label: '$(search) Find symbol', description: 'Search symbols by name', run: () => vscode.commands.executeCommand('pairs.findSymbol') },
    { label: '$(type-hierarchy) Show module map', description: 'Subsystems, layers and cycles', run: () => vscode.commands.executeCommand('pairs.moduleMap') },
    { label: '$(beaker) Test coverage report', description: 'Which functions tests reach (static estimate); copied for pasting into a chat', run: () => vscode.commands.executeCommand('pairs.coverageReport') },
    { label: '$(references) Show Relations window', description: 'Callers and callees of the symbol at the cursor', run: () => vscode.commands.executeCommand('pairs.showRelations') },
    { label: '$(pulse) Open Live Changes', description: 'Watch the structure of the code change as it is saved', run: () => vscode.commands.executeCommand('pairs.openLiveView') },
    vscode.workspace.getConfiguration('pairs.liveView').get<boolean>('enabled', false)
      ? { label: '$(circle-slash) Disable Live Changes', description: 'Stop tracking structure changes', run: () => vscode.commands.executeCommand('pairs.disableLiveView') }
      : { label: '$(play) Enable Live Changes', description: 'Track what saved files change in the structure of the code (off by default)', run: () => vscode.commands.executeCommand('pairs.enableLiveView') },
    { label: '$(export) Export diagram', description: 'Class diagram, call graph or module map as Mermaid', run: () => vscode.commands.executeCommand('pairs.exportDiagram') },
    { label: '$(output) Show log', description: 'Open the PAiRS output channel', run: () => log?.show(true) },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'PAiRS: choose an action' });
  if (pick) await pick.run();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return; // no workspace → nothing to index (palette entries are hidden by `when`)

  log = vscode.window.createOutputChannel('PAiRS', { log: true });
  context.subscriptions.push(log);
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void vscode.window
        .showInformationMessage('PAiRS: workspace folders changed — reload the window to index them.', 'Reload Window')
        .then((choice) => {
          if (choice === 'Reload Window') void vscode.commands.executeCommand('workbench.action.reloadWindow');
        });
    })
  );

  // One Workspace (root/store/indexer/parsers) per open folder — each folder
  // gets its own .pairs/index.db, so a multi-root workspace indexes every
  // folder instead of silently skipping all but the first. A folder whose
  // store fails to open is skipped (one warning), not fatal for the rest.
  const workspaces: Workspace[] = [];
  const failed: string[] = [];
  for (const f of folders) {
    try {
      workspaces.push(await openWorkspace(f, context.extensionPath));
    } catch (err) {
      failed.push(f.name);
      log.error(`Failed to open index for ${f.name}: ${(err as Error).stack ?? (err as Error).message}`);
    }
  }
  if (failed.length > 0) {
    void vscode.window
      .showWarningMessage(`PAiRS: could not open the index for ${failed.join(', ')}. See the PAiRS log for details.`, 'Show Log')
      .then((choice) => {
        if (choice === 'Show Log') log?.show(true);
      });
  }
  allWorkspaces = workspaces;

  if (workspaces.length === 0) {
    // Commands are declared in package.json: register them so they explain
    // themselves instead of failing with "command not found".
    for (const id of ['pairs.reindex', 'pairs.rebuildIndex', 'pairs.findSymbol', 'pairs.moduleMap', 'pairs.coverageReport', 'pairs.showRelations', 'pairs.showMenu', 'pairs.clearActivity', EXPORT_COMMAND, ...LIVE_COMMANDS]) {
      context.subscriptions.push(
        vscode.commands.registerCommand(id, () => {
          void vscode.window.showWarningMessage('PAiRS: no workspace folder could be indexed. See the PAiRS log for details.');
        })
      );
    }
    return;
  }

  for (const ws of workspaces) {
    context.subscriptions.push({
      // Merge the WAL, then close. Best-effort — the process may already be
      // exiting.
      dispose: () => void ws.store.checkpoint().catch(() => {}).finally(() => ws.store.dispose()).catch(() => {}),
    });
    context.subscriptions.push({ dispose: () => ws.parsers.dispose() });
    // `.pairs/watcher.json` heartbeat: tells one-shot CLIs this window keeps
    // the index fresh, so they skip their own refresh. Removed on dispose.
    const stopHeartbeat = startHeartbeat(ws.pairsDir);
    context.subscriptions.push({ dispose: stopHeartbeat });
  }

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'pairs.showMenu';
  context.subscriptions.push(statusBar);
  // The active editor determines which folder's stats the status bar shows
  // (falling back to the aggregate) — react to editor switches, not just
  // index changes.
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => void refreshStatus(allWorkspaces)));

  context.subscriptions.push(
    vscode.commands.registerCommand('pairs.showMenu', () => showMenu()),
    vscode.commands.registerCommand('pairs.reindex', async () => {
      const ws = await pickWorkspace(workspaces);
      if (ws) await reindex(ws);
    }),
    vscode.commands.registerCommand('pairs.rebuildIndex', async () => {
      const ws = await pickWorkspace(workspaces);
      if (ws) await rebuildIndex(ws);
    }),
    vscode.commands.registerCommand('pairs.findSymbol', async () => {
      const ws = await pickWorkspace(workspaces);
      if (ws) await findSymbol(ws);
    }),
    vscode.commands.registerCommand('pairs.coverageReport', async () => {
      const ws = await pickWorkspace(workspaces);
      if (!ws) return;
      // Short text report, not an agent tool: opened as a plain-text document
      // and copied, so it reaches an AI chat only when the user pastes it.
      const text = renderCoverage(await staticCoverage(ws.store, { limit: 25 }));
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: text, language: 'plaintext' }), { preview: true });
      await vscode.env.clipboard.writeText(text);
      void vscode.window.setStatusBarMessage('PAiRS: coverage report copied to the clipboard', 4000);
    }),
    vscode.commands.registerCommand('pairs.moduleMap', async () => {
      const ws = await pickWorkspace(workspaces);
      if (!ws) return;
      // Read-only module-graph webview: Louvain subsystems as
      // columns ordered by dependency layer, drift edges red, cycle edges
      // amber. Self-contained HTML, inline script only (CSP forbids remote
      // scripts) — the script filters/focuses/pans the view and asks the
      // extension to reveal a module (Enter or double-click on a node), it
      // or refresh); it never mutates the graph.
      const renderMap = async () => {
        const map = await moduleMap(ws.store);
        // Project-map overlay (risk, churn, tests); a failure only loses the overlay.
        const overlay = await atlas(ws.store, {
          churn: async () => (vscode.workspace.isTrusted ? fileChurn(ws.root) : new Map()),
          antiPatternsByModule: antiPatternsPerModule(ws.store),
          limit: Number.MAX_SAFE_INTEGER,
        }).catch(() => undefined);
        return moduleMapHtml(map, undefined, overlay);
      };
      const html = await renderMap();
      const existing = moduleMapPanels.get(ws.name);
      if (existing) {
        existing.webview.html = html;
        existing.reveal();
        return;
      }
      const panel = vscode.window.createWebviewPanel('pairsModuleMap', `PAiRS Module Map — ${ws.name}`, vscode.ViewColumn.Active, { enableScripts: true });
      moduleMapPanels.set(ws.name, panel);
      let disposed = false;
      panel.onDidDispose(() => {
        disposed = true;
        if (moduleMapPanels.get(ws.name) === panel) moduleMapPanels.delete(ws.name);
      });
      panel.webview.html = html;
      let refreshing = false;
      panel.webview.onDidReceiveMessage(async (msg: { type?: string; module?: unknown }) => {
        if (msg?.type === 'refresh') {
          if (refreshing || disposed) return;
          refreshing = true;
          try {
            const freshHtml = await renderMap();
            if (!disposed) panel.webview.html = freshHtml;
          } catch (err) {
            if (!disposed) {
              void panel.webview.postMessage({ type: 'refreshFailed' });
              const reason = err instanceof Error ? err.message : String(err);
              void vscode.window.showWarningMessage(`PAiRS: Module Map refresh failed: ${reason}`);
            }
          } finally {
            refreshing = false;
          }
          return;
        }
        if (msg?.type !== 'reveal' || typeof msg.module !== 'string' || !msg.module) return;
        const abs = path.resolve(ws.root, msg.module);
        const relToRoot = path.relative(ws.root, abs);
        if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) return; // never reveal outside the workspace
        const uri = vscode.Uri.file(abs);
        try {
          await vscode.commands.executeCommand('revealInExplorer', uri);
        } catch {
          // Module path may not exist as-is (e.g. depth-collapsed key) — ignore.
        }
      });
    })
  );

  // After commands: a tool-registration failure must not take the palette
  // commands down with it (0.4.0 shipped exactly that failure mode).
  context.subscriptions.push(...registerLmTools(workspaces));

  // Kind-aware insight section in the editor hover (`pairs.hover.enabled`).
  // Source Insight-style Relations window (`pairs.relations.enabled`, off by
  // default). While it is visible the hover section steps aside.
  const relations = registerRelationsView(context, workspaces);
  const invalidateHover = registerInsightHover(context, workspaces, relations.visible);
  const refreshLens = registerCallerLens(context, workspaces);
  invalidateInsight = () => {
    invalidateHover();
    relations.invalidate();
    refreshLens();
  };
  registerDiagramExport(context, workspaces);

  // "Live Changes": what saves do to the structure of the code, as they happen.
  const liveChannel = registerLiveView(context, workspaces, (m) => log?.warn(m));

  // One watcher + queue per folder — each routes into its own folder's
  // indexer, never a queue shared across folders.
  for (const ws of workspaces) {
    const folder = folders.find((f) => f.name === ws.name)!;
    // Incremental loop: source saves/creates/deletes flow through
    // the debounced WatchQueue into indexFile/removeFile (both serialized on the
    // indexer's opChain), then the status bar refreshes — it tracks the code
    // without a manual reindex.
    // Memory: drop the store's caches 60 s after the last flush (debounced).
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearIdle = (): void => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = undefined;
    };
    context.subscriptions.push({ dispose: clearIdle });
    // "database is locked" while a CLI indexes is transient: retry a failed
    // path up to twice, ~2 s apart. No popups — just the log.
    const retries = new Map<string, number>();
    const live = liveChannel(ws);
    context.subscriptions.push({ dispose: () => live.dispose() });
    const queue: WatchQueue = new WatchQueue({
      onFlushStart: (changed, removed) => whileBusy(ws, () => live.begin([...changed, ...removed])),
      indexFile: (p) => whileBusy(ws, () => ws.indexer.indexFile(p)),
      removeFile: (p) => whileBusy(ws, () => ws.indexer.removeFile(p)),
      onError: (p, err) => {
        const n = retries.get(p) ?? 0;
        log?.warn(`[${ws.name}] indexing ${p} failed (attempt ${n + 1}): ${err.message}`);
        if (n < 2) {
          retries.set(p, n + 1);
          // Re-check the disk at retry time: a failed delete must be retried as a delete.
          setTimeout(() => (fsSync.existsSync(path.join(ws.root, p)) ? queue.changed(p) : queue.deleted(p)), 2000);
        } else {
          retries.delete(p);
        }
      },
      onFlushError: (err) => log?.error(`[${ws.name}] post-flush refresh failed: ${err.message}`),
      onFlushed: async (changed, removed) => {
        for (const p of [...changed, ...removed]) retries.delete(p);
        // Best effort (a CLI may hold the writer): a failed checkpoint must not
        // skip the hover/status refresh below.
        await ws.store.checkpoint().catch((err: unknown) => log?.warn(`[${ws.name}] checkpoint skipped: ${(err as Error).message}`));
        invalidateInsight();
        live.flushed();
        await recomputeStats(ws);
        await refreshStatus(allWorkspaces);
        clearIdle();
        idleTimer = setTimeout(() => releaseMemory(ws), IDLE_RELEASE_MS);
      },
    }, 150, {
      onError: (err) => log?.error(`[${ws.name}] watch flush failed: ${err.message}`),
    });
    watchQueues.push(queue);
    context.subscriptions.push({ dispose: () => queue.dispose() });
    const srcWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
    // Same exclusion rules as the full-index walker (SKIP_DIRS, dot-dirs,
    // nested-repo boundaries, root + nested .gitignore) — so a gitignored file
    // or a linked worktree's copy never gets indexed between full indexes.
    const rel = (uri: vscode.Uri): string | null => {
      // Cheapest test first: most events (assets, lockfiles, build output) are
      // not source files, so skip the path math and ignore-rule matching.
      if (!langForPath(uri.fsPath)) return null;
      const r = path.relative(ws.root, uri.fsPath).split(path.sep).join('/');
      return !r.startsWith('..') && !path.isAbsolute(r) && !ws.filter.isExcluded(r) ? r : null;
    };
    srcWatcher.onDidChange((u) => { const r = rel(u); if (r) { clearIdle(); queue.changed(r); } });
    // A folder rename/move/delete raises one event for the folder only, so the
    // source files under it have to be looked up.
    const dirRel = (uri: vscode.Uri): string | null => {
      const r = path.relative(ws.root, uri.fsPath).split(path.sep).join('/');
      return r !== '' && !r.startsWith('..') && !path.isAbsolute(r) && !ws.filter.isExcluded(r) ? r : null;
    };
    const onFolderEvent = async (dir: string, created: boolean): Promise<void> => {
      if (created) {
        if (!fsSync.statSync(path.join(ws.root, dir)).isDirectory()) return;
        for (const p of await nodeListWorkspaceFiles(ws.root)()) if (p.startsWith(`${dir}/`)) queue.changed(p);
      } else {
        for (const f of await ws.store.listFiles()) if (f.path.startsWith(`${dir}/`)) queue.deleted(f.path);
      }
    };
    const folderEvent = (uri: vscode.Uri, created: boolean): void => {
      const dir = dirRel(uri);
      if (!dir) return;
      clearIdle();
      void onFolderEvent(dir, created).catch((err: unknown) => log?.warn(`[${ws.name}] folder event for ${dir} failed: ${(err as Error).message}`));
    };
    srcWatcher.onDidCreate((u) => { const r = rel(u); if (r) { clearIdle(); queue.changed(r); } else folderEvent(u, true); });
    srcWatcher.onDidDelete((u) => { const r = rel(u); if (r) { clearIdle(); queue.deleted(r); } else folderEvent(u, false); });
    context.subscriptions.push(srcWatcher);

    // Index on activation so the graph is fresh the moment Copilot or a CLI
    // call needs it; do it in the background so activation isn't blocked.
    // wait:false — if a CLI is already indexing this root, skip and just
    // refresh the status from its result.
    void reindex(ws, false).then(() => {
      invalidateInsight();
      live.seed();
    }).catch((err: unknown) => {
      log?.error(`[${ws.name}] indexing failed: ${(err as Error).stack ?? (err as Error).message}`);
      void vscode.window.showWarningMessage(`PAiRS: indexing ${ws.name} failed — ${(err as Error).message}`);
    });
  }

  // Claude Code skill: one user-level copy by default (so no checkout is
  // dirtied), per-workspace or off by setting. Content-compared before any write.
  const skillLocation = vscode.workspace.getConfiguration('pairs').get<SkillLocation>('skillLocation', 'user');
  const skillRoots = skillLocation === 'workspace' ? workspaces.map((w) => w.root) : [workspaces[0]!.root];
  void Promise.all(skillRoots.map((root) => writeSkillFiles(root, skillLocation))).catch(() => {
    /* a missing skill must never break activation */
  });

  // Marketplace installs never run npm's postinstall hook, so link the
  // bundled CLI onto PATH here instead — the only path that covers every
  // install method (Marketplace, .vsix, npm install).
  void ensureCliLinked(context.extensionPath);
}

export async function deactivate(): Promise<void> {
  // Subscriptions handle disposal of the store, parsers and status bar.
  // Pending watch flushes land first, so the store is not closed mid-write.
  await Promise.all(watchQueues.map((q) => q.dispose()));
}
