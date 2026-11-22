/**
 * "PAiRS insight" hover: appends a short, kind-aware section (callers/callees,
 * supertypes/subtypes, type/readers/writers) to VS Code's normal hover for the
 * symbol under the mouse. Hover providers are merged by VS Code, so this never
 * replaces the language server's hover, Go to Definition or any keybinding.
 *
 * Cheap by construction: only direct edges from the existing index (a few
 * indexed SQLite lookups), a one-entry cache for repeated hovers on the same
 * word, and nothing at all for files PAiRS does not index. A small list of
 * recently focused files (in-memory only, never persisted) ranks the refs the
 * user is most likely to want first.
 *
 * Setting `pairs.hover.enabled` registers/unregisters the provider live.
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { langForPath } from '../../core/indexer/parserRegistry';
import { resolveSymbolAt, symbolInsight, type InsightRef, type SymbolInsight } from '../../core/analyze/symbolInsight';
import type { CodeStore } from '../../store/graph/codeStore';
import type { SymbolKind } from '../../core/indexer/types';

export interface HoverWorkspace {
  root: string;
  name: string;
  store: CodeStore;
}

const OPEN_CMD = 'pairs.openLocation';
const PEEK_CMD = 'pairs.peekLocations';
const RECENT_MAX = 20;

type Loc = [file: string, line: number];

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

// ---------------------------------------------------------------------------
// Look. VS Code's hover sanitizer allows exactly one inline style shape on a
// <span>: `color:…;background-color:…;border-radius:Npx;` (each optional, in
// that order, no spaces; colors as #hex or var(--vscode-…)). Within that:
//  - badges are solid, saturated fills with white text, so they read the same
//    on every light, dark and high-contrast theme and mark the block as PAiRS;
//  - symbol names take the theme's own symbol-icon colors (the ones the
//    Outline view uses), so they are colorful yet always tuned to the theme.
// ---------------------------------------------------------------------------

const BRAND = '#c026d3'; // fuchsia: the PAiRS chip

/** Section title → codicon + badge fill. All fills keep ≥4.5:1 contrast with white text. */
const SECTION_STYLE: Record<string, { icon: string; bg: string }> = {
  Callers: { icon: 'call-incoming', bg: '#2563eb' },
  Calls: { icon: 'call-outgoing', bg: '#7c3aed' },
  'Extends / implements': { icon: 'type-hierarchy-super', bg: '#b45309' },
  Subtypes: { icon: 'type-hierarchy-sub', bg: '#be185d' },
  'Used by': { icon: 'references', bg: '#047857' },
  Members: { icon: 'symbol-field', bg: '#475569' },
  Type: { icon: 'symbol-class', bg: '#0e7490' },
  'Read by': { icon: 'eye', bg: '#15803d' },
  'Written by': { icon: 'edit', bg: '#b91c1c' },
};
const DEFAULT_SECTION = { icon: 'link', bg: '#475569' };

/** Kind → codicon + theme color var (symbolIcon.*Foreground) + header badge fill. */
const KIND_STYLE: Record<SymbolKind, { icon: string; color: string; bg: string }> = {
  function: { icon: 'symbol-method', color: 'functionForeground', bg: '#6d28d9' },
  method: { icon: 'symbol-method', color: 'methodForeground', bg: '#6d28d9' },
  macro: { icon: 'symbol-constant', color: 'functionForeground', bg: '#6d28d9' },
  class: { icon: 'symbol-class', color: 'classForeground', bg: '#c2410c' },
  struct: { icon: 'symbol-structure', color: 'structForeground', bg: '#c2410c' },
  impl: { icon: 'symbol-class', color: 'classForeground', bg: '#c2410c' },
  interface: { icon: 'symbol-interface', color: 'interfaceForeground', bg: '#1d4ed8' },
  trait: { icon: 'symbol-interface', color: 'interfaceForeground', bg: '#1d4ed8' },
  enum: { icon: 'symbol-enum', color: 'enumeratorForeground', bg: '#a16207' },
  field: { icon: 'symbol-field', color: 'fieldForeground', bg: '#0f766e' },
  var: { icon: 'symbol-variable', color: 'variableForeground', bg: '#0f766e' },
  param: { icon: 'symbol-variable', color: 'variableForeground', bg: '#0f766e' },
  const: { icon: 'symbol-constant', color: 'constantForeground', bg: '#0f766e' },
  static: { icon: 'symbol-variable', color: 'variableForeground', bg: '#0f766e' },
  module: { icon: 'symbol-namespace', color: 'moduleForeground', bg: '#4b5563' },
};

const MUTED = 'var(--vscode-descriptionForeground)';

function esc(text: string): string {
  // HTML-escape, then neutralise markdown and theme-icon syntax inside link text.
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]$]/g, (c) => `\\${c}`);
}

function badge(text: string, bg: string, icon?: string): string {
  const label = `${icon ? `$(${icon})&nbsp;` : ''}${text}`;
  return `<span style="color:#ffffff;background-color:${bg};border-radius:4px;">&nbsp;${label}&nbsp;</span>`;
}

function tint(html: string, color: string): string {
  return `<span style="color:${color};">${html}</span>`;
}

function cmdLink(html: string, cmd: string, args: unknown[], tooltip?: string): string {
  const uri = `command:${cmd}?${encodeURIComponent(JSON.stringify(args))}`;
  return `[${html}](${uri}${tooltip ? ` "${tooltip.replace(/["\\]/g, "'")}"` : ''})`;
}

function render(ins: SymbolInsight, ws: HoverWorkspace, at: { uri: string; line: number; character: number }, maxItems: number): vscode.MarkdownString {
  const s = ins.symbol;
  const md = new vscode.MarkdownString(undefined, true);
  // Only our own two commands may run from this hover's links.
  md.isTrusted = { enabledCommands: [OPEN_CMD, PEEK_CMD] };
  md.supportThemeIcons = true;
  md.supportHtml = true;

  const kind = KIND_STYLE[s.kind] ?? KIND_STYLE.module;
  const title = s.qualified && s.qualified.length <= 60 ? s.qualified : s.name;
  const where = cmdLink(tint(esc(`${s.file}:${s.startLine}`), MUTED), OPEN_CMD, [ws.name, s.file, s.startLine], 'Go to declaration');
  const alt = ins.alternatives > 0 ? ` ${tint(`· +${ins.alternatives} same-named`, MUTED)}` : '';
  md.appendMarkdown(
    `${badge('PAiRS', BRAND, 'sparkle')} ${badge(s.kind, kind.bg, kind.icon)} ` +
      `**${tint(esc(title), `var(--vscode-symbolIcon-${kind.color})`)}** ${where}${alt}\n\n`
  );

  if (ins.sections.length === 0) {
    md.appendMarkdown(tint('$(info) No indexed references yet.', MUTED));
    return md;
  }
  for (const sec of ins.sections) {
    const style = SECTION_STYLE[sec.title] ?? DEFAULT_SECTION;
    const shown = sec.refs.slice(0, maxItems);
    const item = (r: InsightRef): string => {
      const own = r.symbol.parentId === s.id; // a member: the type is already in the header
      const name = !own && r.symbol.qualified && r.symbol.qualified.length <= 48 ? r.symbol.qualified : r.symbol.name;
      const k = KIND_STYLE[r.symbol.kind] ?? KIND_STYLE.module;
      const text = tint(`$(${k.icon})&nbsp;${esc(name)}`, `var(--vscode-symbolIcon-${k.color})`) + (r.fuzzy ? tint('?', MUTED) : '');
      return cmdLink(text, OPEN_CMD, [ws.name, r.file, r.line], `${r.file}:${r.line}${r.fuzzy ? ' (fuzzy: name-only match)' : ''}`);
    };
    const count = sec.refs.length === sec.sites ? `${sec.refs.length}` : `${sec.refs.length}·${sec.sites}`;
    const locs: Loc[] = sec.refs.map((r) => [r.file, r.line]);
    const hidden = sec.refs.length - shown.length;
    const more =
      sec.refs.length > 1
        ? ` ${cmdLink(tint(hidden > 0 ? `$(chevron-right)&nbsp;+${hidden} more` : '$(eye)&nbsp;peek', MUTED), PEEK_CMD, [ws.name, at, locs], 'Show all in a peek view')}`
        : '';
    const sep = ` ${tint('·', MUTED)} `;
    md.appendMarkdown(`${badge(`${sec.title}&nbsp;${count}`, style.bg, style.icon)} ${shown.map(item).join(sep)}${more}  \n`);
  }
  return md;
}

/** Registers the hover + its link commands. Returns a cache invalidator to call after the index changes. */
export function registerInsightHover(
  context: vscode.ExtensionContext,
  workspaces: readonly HoverWorkspace[],
  /** True while the Relations window shows the same information: the hover steps aside. */
  suppressed: () => boolean = () => false
): () => void {
  const byName = new Map(workspaces.map((w) => [w.name, w]));
  const wsFor = (uri: vscode.Uri): HoverWorkspace | undefined => {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder ? byName.get(folder.name) : undefined;
  };

  // Recently focused source files (absolute fsPath), most recent first.
  const recent: string[] = [];
  const touch = (e: vscode.TextEditor | undefined): void => {
    const p = e?.document.uri.scheme === 'file' ? e.document.uri.fsPath : undefined;
    if (!p || !langForPath(p)) return;
    const i = recent.indexOf(p);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift(p);
    if (recent.length > RECENT_MAX) recent.length = RECENT_MAX;
  };
  touch(vscode.window.activeTextEditor);
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(touch));

  const toUri = (ws: HoverWorkspace, file: string): vscode.Uri => vscode.Uri.file(path.join(ws.root, file));
  const toLocation = (ws: HoverWorkspace, [file, line]: Loc): vscode.Location =>
    new vscode.Location(toUri(ws, file), new vscode.Position(Math.max(0, line - 1), 0));

  context.subscriptions.push(
    vscode.commands.registerCommand(OPEN_CMD, async (wsName: string, file: string, line: number) => {
      const ws = byName.get(wsName);
      if (!ws || typeof file !== 'string') return;
      const abs = path.resolve(ws.root, file);
      const rel = path.relative(ws.root, abs);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return;
      const pos = new vscode.Position(Math.max(0, line - 1), 0);
      try {
        await vscode.window.showTextDocument(vscode.Uri.file(abs), { selection: new vscode.Range(pos, pos) });
      } catch {
        void vscode.window.showWarningMessage(`PAiRS: cannot open ${file}`);
      }
    }),
    vscode.commands.registerCommand(
      PEEK_CMD,
      async (wsName: string, at: { uri: string; line: number; character: number }, locs: Loc[]) => {
        const ws = byName.get(wsName);
        if (!ws || !Array.isArray(locs)) return;
        await vscode.commands.executeCommand(
          'editor.action.peekLocations',
          vscode.Uri.parse(at.uri),
          new vscode.Position(at.line, at.character),
          locs.map((l) => toLocation(ws, l)),
          'peek'
        );
      }
    )
  );

  // One-entry cache: the mouse resting on (or re-entering) the same word.
  let last: { key: string; hover: vscode.Hover | null } | undefined;
  // Bumped whenever cached results go stale; a query that started before a bump must not re-populate `last`.
  let gen = 0;

  const provider: vscode.HoverProvider = {
    async provideHover(doc, position, token) {
      const g = gen;
      if (doc.uri.scheme !== 'file' || !langForPath(doc.uri.fsPath) || suppressed()) return null;
      const ws = wsFor(doc.uri);
      if (!ws) return null;
      const range = doc.getWordRangeAtPosition(position);
      if (!range) return null;
      const word = doc.getText(range);
      if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(word)) return null;

      const cfg = vscode.workspace.getConfiguration('pairs.hover');
      const maxItems = Math.min(20, Math.max(1, cfg.get<number>('maxItems', 5)));
      const includeFuzzy = cfg.get<boolean>('includeFuzzy', false);
      const file = toPosix(path.relative(ws.root, doc.uri.fsPath));
      const line = position.line + 1;
      const key = `${doc.uri.toString()}@${doc.version}:${line}:${range.start.character}:${word}:${maxItems}:${includeFuzzy}:${recent[0] ?? ''}`;
      if (last?.key === key) return last.hover;

      try {
        const hit = await resolveSymbolAt(ws.store, file, line, word);
        if (token.isCancellationRequested) return null;
        let hover: vscode.Hover | null = null;
        if (hit) {
          const recentFiles = recent.map((p) => toPosix(path.relative(ws.root, p)));
          const ins = await symbolInsight(ws.store, hit.symbol, { includeFuzzy, recentFiles }, hit.alternatives);
          if (token.isCancellationRequested) return null;
          const at = { uri: doc.uri.toString(), line: position.line, character: position.character };
          hover = new vscode.Hover(render(ins, ws, at, maxItems), range);
        }
        if (g === gen) last = { key, hover };
        return hover;
      } catch {
        // Store closed / mid-rebuild: a hover must never surface an error.
        return null;
      }
    },
  };

  let registration: vscode.Disposable | undefined;
  const apply = (): void => {
    const enabled = vscode.workspace.getConfiguration('pairs.hover').get<boolean>('enabled', true);
    if (enabled && !registration) {
      registration = vscode.languages.registerHoverProvider({ scheme: 'file' }, provider);
    } else if (!enabled && registration) {
      registration.dispose();
      registration = undefined;
      last = undefined;
    }
  };
  apply();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('pairs.hover')) {
        gen++;
        last = undefined;
        apply();
      }
    }),
    { dispose: () => registration?.dispose() }
  );
  return () => {
    gen++;
    last = undefined;
  };
}
