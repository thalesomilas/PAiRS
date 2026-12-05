/**
 * "PAiRS Relations" window (Source Insight-style relation window): a webview
 * view in the bottom panel that draws the call / type / data relations of the
 * symbol under the editor cursor. Off by default (`pairs.relations.enabled`);
 * while it is visible it takes over from the PAiRS hover section, so clicking
 * a symbol shows its relations here instead of in a popup.
 *
 * Lightweight: nothing runs while the view is hidden; cursor moves are
 * debounced; each diagram is a few batched indexed queries (relationGraph.ts);
 * the webview only renders. History (back/forward) lives in memory.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { langForPath } from '../../core/indexer/parserRegistry';
import { resolveSymbolAt } from '../../core/analyze/symbolInsight';
import { expandNode, relationGraph, type Frontier, type RelNode } from '../../core/analyze/relationGraph';
import { relationsHtml } from '../../core/analyze/relationGraphHtml';
import type { SymbolKind, SymbolRecord } from '../../core/indexer/types';
import { SYMBOL_KINDS } from '../../core/indexer/types';
import type { HoverWorkspace } from './hover';

export const RELATIONS_VIEW = 'pairs.relations';
const SHOW_CMD = 'pairs.showRelations';
const FOLLOW_DEBOUNCE_MS = 300;
const HISTORY_MAX = 50;
const IDENT = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

interface Target {
  ws: string;
  id: number;
}

export interface RelationsHandle {
  /** True while the window is open and on screen (the hover steps aside). */
  visible(): boolean;
  /** The index changed: mark the diagram stale (never redraws by itself). */
  invalidate(): void;
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

const slim = (s: SymbolRecord): { id: number; name: string; qualified?: string; kind: SymbolKind; file: string; line: number } => ({
  id: s.id,
  name: s.name,
  ...(s.qualified && s.qualified !== s.name ? { qualified: s.qualified } : {}),
  kind: s.kind,
  file: s.file,
  line: s.startLine,
});

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

export function registerRelationsView(context: vscode.ExtensionContext, workspaces: readonly HoverWorkspace[]): RelationsHandle {
  const byName = new Map(workspaces.map((w) => [w.name, w]));
  const wsFor = (uri: vscode.Uri): HoverWorkspace | undefined => {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder ? byName.get(folder.name) : undefined;
  };
  const cfg = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('pairs.relations');

  let view: vscode.WebviewView | undefined;
  let current: Target | undefined;
  const back: Target[] = [];
  const fwd: Target[] = [];
  let depth = Math.min(6, Math.max(1, cfg().get<number>('depth', 2)));
  let fuzzy = false;
  let follow = true;
  let stale = false;
  /** Selection events caused by our own jumps are not "the user clicked something". */
  let ignoreSelectionUntil = 0;
  /** Draw generation (latest draw wins). */
  let seq = 0;
  /** Cursor-resolution generation: separate so a cursor move that resolves to nothing never aborts a draw. */
  let edSeq = 0;
  /** `file:line:word` of the last cursor position that resolved to `current`: the same spot costs no query. */
  let lastSpot = '';

  /** Resolve a webview-supplied workspace-relative path; undefined if it escapes the root. */
  const insideRoot = (root: string, file: string): vscode.Uri | undefined => {
    const abs = path.resolve(root, file);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
    return vscode.Uri.file(abs);
  };

  const post = (m: unknown): void => {
    void view?.webview.postMessage(m);
  };
  const sendPrefs = (): void => post({ type: 'prefs', depth, fuzzy, follow, canBack: back.length > 0, canFwd: fwd.length > 0 });

  async function draw(t: Target): Promise<void> {
    const ws = byName.get(t.ws);
    if (!ws) return;
    const my = ++seq;
    post({ type: 'busy', on: true });
    try {
      const sym = await ws.store.get(t.id);
      if (my !== seq) return;
      if (!sym) {
        post({ type: 'empty', text: 'That symbol is no longer in the index' });
        return;
      }
      const graph = await relationGraph(ws.store, sym, { depth, includeFuzzy: fuzzy, maxPerNode: cfg().get<number>('maxPerNode', 12) });
      if (my !== seq) return;
      stale = false;
      sendPrefs();
      post({ type: 'graph', graph, center: sym.id });
    } catch {
      // Store closed / mid-rebuild: keep the old diagram, never surface an error.
      post({ type: 'busy', on: false });
    }
  }

  /** Center on `t`, pushing the previous center onto the back stack. */
  async function navigate(t: Target): Promise<void> {
    if (current && current.ws === t.ws && current.id === t.id) {
      if (stale) await draw(t);
      return;
    }
    if (current) {
      back.push(current);
      if (back.length > HISTORY_MAX) back.shift();
    }
    fwd.length = 0;
    current = t;
    await draw(t);
  }

  /** Symbol under the cursor of `editor`; ambiguous names offer a choice. */
  async function fromEditor(editor: vscode.TextEditor | undefined, explicit: boolean, offerChoices = explicit): Promise<void> {
    if (!editor || editor.document.uri.scheme !== 'file' || !langForPath(editor.document.uri.fsPath)) return;
    const ws = wsFor(editor.document.uri);
    if (!ws) return;
    const doc = editor.document;
    const position = editor.selection.active;
    const range = doc.getWordRangeAtPosition(position);
    if (!range) return;
    const word = doc.getText(range);
    if (!IDENT.test(word)) return;
    const file = toPosix(path.relative(ws.root, doc.uri.fsPath));
    // Same word on the same line as the last resolved move (caret nudged within it): nothing to requery.
    const spot = `${doc.uri.toString()}:${position.line}:${range.start.character}:${word}`;
    if (!explicit && current && !stale && spot === lastSpot) return;
    const my = ++edSeq;
    try {
      const hit = await resolveSymbolAt(ws.store, file, position.line + 1, word);
      if (my !== edSeq) return;
      if (hit) {
        lastSpot = spot;
        await navigate({ ws: ws.name, id: hit.symbol.id });
        return;
      }
      const found = await ws.store.lookup(word);
      if (my !== edSeq) return;
      const cands = Array.isArray(found) ? found : found.candidates;
      if (cands.length === 1 && explicit) {
        // A unique name the cursor could not be pinned to (e.g. an unresolved call): still worth drawing.
        lastSpot = spot;
        await navigate({ ws: ws.name, id: cands[0]!.id });
      } else if (cands.length > 1 && offerChoices) {
        lastSpot = '';
        post({ type: 'choices', word, total: cands.length, candidates: cands.slice(0, 24).map(slim) });
        current = undefined;
      } else if (explicit) {
        post({ type: 'empty', text: `PAiRS has no indexed symbol named ${word}` });
      }
    } catch {
      /* store busy: ignore this cursor move */
    }
  }

  async function openAt(wsName: string, file: string, line: number, name: string): Promise<void> {
    const ws = byName.get(wsName);
    if (!ws) return;
    const uri = insideRoot(ws.root, file);
    if (!uri) return;
    try {
      ignoreSelectionUntil = Date.now() + 600;
      const doc = await vscode.workspace.openTextDocument(uri);
      const ln = Math.min(Math.max(0, line - 1), Math.max(0, doc.lineCount - 1));
      const text = doc.lineAt(ln).text;
      // Select the name on that line (whole-word), else just put the caret there.
      const lit = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = new RegExp(`(?<![\\p{L}\\p{N}_$])${lit}(?![\\p{L}\\p{N}_$])`, 'u').exec(text);
      const start = new vscode.Position(ln, m ? m.index : doc.lineAt(ln).firstNonWhitespaceCharacterIndex);
      const end = m ? start.translate(0, name.length) : start;
      ignoreSelectionUntil = Date.now() + 600;
      await vscode.window.showTextDocument(doc, { selection: new vscode.Range(start, end), preserveFocus: true, preview: true });
    } catch {
      // Deleted / unreadable file: a transient status-bar note, no error toast.
      vscode.window.setStatusBarMessage('PAiRS: file no longer exists', 4000);
    }
  }

  function asFrontier(v: unknown): Frontier | undefined {
    if (!v || typeof v !== 'object') return undefined;
    const n = v as Record<string, unknown>;
    if (typeof n.key !== 'string' || !/^(c|[io]\d+(\.\d+)*)$/.test(n.key)) return undefined;
    if (!isInt(n.id) || !isInt(n.depth) || typeof n.file !== 'string') return undefined;
    if (n.side !== 'in' && n.side !== 'out') return undefined;
    if (typeof n.kind !== 'string' || !(SYMBOL_KINDS as readonly string[]).includes(n.kind)) return undefined;
    if (!Array.isArray(n.path) || n.path.length > 64 || !n.path.every(isInt)) return undefined;
    return { key: n.key, id: n.id, kind: n.kind as SymbolKind, file: n.file, side: n.side, depth: n.depth, path: n.path as number[] };
  }

  async function expand(f: Frontier, all: boolean): Promise<void> {
    const cur = current;
    const ws = cur && byName.get(cur.ws);
    if (!cur || !ws) return;
    const my = seq;
    try {
      const res = await expandNode(ws.store, f, { includeFuzzy: fuzzy, all, levels: 1, maxPerNode: cfg().get<number>('maxPerNode', 12) });
      // Re-centered or redrawn meanwhile: this reply belongs to another graph (the new draw clears busy).
      if (current !== cur || seq !== my) return;
      const nodes: RelNode[] = res.nodes;
      post({ type: 'expanded', key: f.key, side: f.side, nodes, hidden: Object.fromEntries(res.hidden), center: cur.id });
    } catch {
      post({ type: 'busy', on: false });
    }
  }

  async function onMessage(m: Record<string, unknown>): Promise<void> {
    switch (m?.type) {
      case 'ready':
        sendPrefs();
        if (current) await draw(current);
        else await fromEditor(vscode.window.activeTextEditor, false);
        return;
      case 'open':
        if (current && typeof m.file === 'string' && isInt(m.line) && typeof m.name === 'string') await openAt(current.ws, m.file, m.line, m.name);
        return;
      case 'focus':
        lastSpot = '';
        if (isInt(m.id)) await navigate({ ws: current?.ws ?? lastWs(), id: m.id });
        return;
      case 'expand': {
        const f = asFrontier(m.node);
        if (f) await expand(f, m.all === true);
        return;
      }
      case 'all': {
        if (!current || (m.side !== 'in' && m.side !== 'out')) return;
        const cur = current;
        const ws = byName.get(cur.ws);
        const sym = ws && (await ws.store.get(cur.id));
        if (sym && current === cur) await expand({ key: 'c', id: sym.id, kind: sym.kind, file: sym.file, side: m.side, depth: 0, path: [sym.id] }, true);
        return;
      }
      case 'back':
      case 'fwd': {
        const from = m.type === 'back' ? back : fwd;
        const to = m.type === 'back' ? fwd : back;
        const t = from.pop();
        if (!t) return;
        lastSpot = '';
        if (current) to.push(current);
        current = t;
        await draw(t);
        return;
      }
      case 'depth':
        if (isInt(m.delta)) {
          depth = Math.min(6, Math.max(1, depth + m.delta));
          if (current) await draw(current);
          else sendPrefs();
        }
        return;
      case 'fuzzy':
        fuzzy = m.on === true;
        if (current) await draw(current);
        else sendPrefs();
        return;
      case 'follow':
        follow = m.on === true;
        sendPrefs();
        if (follow) await fromEditor(vscode.window.activeTextEditor, false);
        return;
      case 'refresh':
        if (current) await draw(current);
        else await fromEditor(vscode.window.activeTextEditor, true);
        return;
    }
  }

  const lastWs = (): string => {
    const ed = vscode.window.activeTextEditor;
    return (ed && wsFor(ed.document.uri)?.name) ?? workspaces[0]?.name ?? '';
  };

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(v) {
      view = v;
      v.webview.options = { enableScripts: true, localResourceRoots: [] };
      v.webview.html = relationsHtml(crypto.randomBytes(16).toString('base64'), v.webview.cspSource);
      v.webview.onDidReceiveMessage((m: Record<string, unknown>) => void onMessage(m).catch(() => undefined));
      v.onDidChangeVisibility(() => {
        if (v.visible && follow) void fromEditor(vscode.window.activeTextEditor, false);
      });
      v.onDidDispose(() => {
        if (view === v) view = undefined;
      });
    },
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const lastVersion = new Map<string, number>();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(RELATIONS_VIEW, provider),
    vscode.window.onDidChangeTextEditorSelection((e) => {
      // Typing moves the caret too; only follow moves that did not edit the text.
      // Tracked even while hidden/pinned so the first event after showing isn't mistaken for an edit.
      const key = e.textEditor.document.uri.toString();
      const version = e.textEditor.document.version;
      const edited = lastVersion.has(key) && lastVersion.get(key) !== version;
      lastVersion.delete(key);
      lastVersion.set(key, version);
      if (lastVersion.size > 64) lastVersion.delete(lastVersion.keys().next().value as string);
      if (!view?.visible || !follow) return;
      // Our own jumps from the diagram must not re-center it.
      if (Date.now() < ignoreSelectionUntil) return;
      if (e.selections.length !== 1) return;
      if (edited) return;
      const byMouse = e.kind === vscode.TextEditorSelectionChangeKind.Mouse;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void fromEditor(e.textEditor, false, byMouse);
      }, FOLLOW_DEBOUNCE_MS);
    }),
    vscode.commands.registerCommand(SHOW_CMD, async () => {
      const editor = vscode.window.activeTextEditor;
      const scoped = vscode.workspace.getConfiguration('pairs.relations', editor?.document.uri);
      if (!scoped.get<boolean>('enabled', false)) {
        // Write where the effective value lives, else a workspace-level `false` would win over Global.
        const insp = scoped.inspect<boolean>('enabled');
        const target =
          insp?.workspaceFolderValue !== undefined
            ? vscode.ConfigurationTarget.WorkspaceFolder
            : insp?.workspaceValue !== undefined
              ? vscode.ConfigurationTarget.Workspace
              : vscode.ConfigurationTarget.Global;
        await scoped.update('enabled', true, target);
      }
      await vscode.commands.executeCommand(`${RELATIONS_VIEW}.focus`);
      await fromEditor(editor, true);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('pairs.relations')) return;
      if (e.affectsConfiguration('pairs.relations.depth')) depth = Math.min(6, Math.max(1, cfg().get<number>('depth', 2)));
      const redraw = e.affectsConfiguration('pairs.relations.depth') || e.affectsConfiguration('pairs.relations.maxPerNode');
      if (redraw && view?.visible) {
        if (current) void draw(current);
        else sendPrefs();
      } else if (e.affectsConfiguration('pairs.relations.depth')) sendPrefs();
    }),
    { dispose: () => timer !== undefined && clearTimeout(timer) }
  );

  return {
    visible: () => view?.visible === true && cfg().get<boolean>('enabled', false),
    invalidate: () => {
      stale = true;
      if (view?.visible && current) post({ type: 'stale' });
    },
  };
}
