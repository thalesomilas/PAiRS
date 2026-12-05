/**
 * Symbol insight: "what matters about the thing under the cursor", picked by
 * symbol kind so the user never has to choose a view —
 *   function/method/macro → callers + callees
 *   class/struct/interface/trait/enum → supertypes + subtypes + members
 *   field/var/const/static/param → its type + readers + writers
 *   module → importers
 * Editor-agnostic (the VS Code hover renders it). Only direct edges are read —
 * a handful of indexed lookups — so it is cheap enough to run on every hover.
 */

import type { CodeStore } from '../../store/graph/codeStore';
import type { EdgeKind, EdgeRecord, SymbolKind, SymbolRecord } from '../indexer/types';

export interface InsightRef {
  symbol: SymbolRecord;
  /** File + 1-based line to jump to: the reference site for edges, the declaration otherwise. */
  file: string;
  line: number;
  fuzzy: boolean;
}

export interface InsightSection {
  /** e.g. "Callers", "Subtypes". */
  title: string;
  /** Distinct related symbols (resolved first), ranked; may exceed the shown limit. */
  refs: InsightRef[];
  /** Reference sites (edges), counted before de-duplication by symbol. */
  sites: number;
}

export interface SymbolInsight {
  symbol: SymbolRecord;
  /** Other same-name symbols when the name could not be pinned to one. */
  alternatives: number;
  sections: InsightSection[];
}

export interface InsightOptions {
  /** Include name-only (fuzzy) edges. Default false (G3). */
  includeFuzzy?: boolean;
  /** Files the user visited recently, most recent first — refs there rank higher. */
  recentFiles?: readonly string[];
}

const CALLABLE: ReadonlySet<SymbolKind> = new Set(['function', 'method', 'macro']);
const TYPE: ReadonlySet<SymbolKind> = new Set(['class', 'struct', 'interface', 'trait', 'enum', 'impl']);
const VALUE: ReadonlySet<SymbolKind> = new Set(['field', 'var', 'param', 'const', 'static']);

/** Smallest symbol in `outline` whose range contains `line`. */
function enclosing(outline: SymbolRecord[], line: number): SymbolRecord | undefined {
  let best: SymbolRecord | undefined;
  for (const s of outline) {
    if (s.startLine <= line && line <= s.endLine && (!best || s.endLine - s.startLine < best.endLine - best.startLine)) best = s;
  }
  return best;
}

/**
 * Resolve the symbol named `word` at `file:line` (1-based). Order: a
 * declaration of that name on this line; a resolved edge from the enclosing
 * symbol to a target of that name (on this line first); a unique global
 * name; a same-file declaration. Returns null when nothing matches.
 */
export async function resolveSymbolAt(
  store: CodeStore,
  file: string,
  line: number,
  word: string
): Promise<{ symbol: SymbolRecord; alternatives: number } | null> {
  const outline = await store.outline(file);
  const decl = outline.find((s) => s.name === word && s.startLine === line);
  if (decl) return { symbol: decl, alternatives: 0 };

  // A reference inside some symbol's body: follow that symbol's own edges.
  const scopes: SymbolRecord[] = [];
  for (let s = enclosing(outline, line); s; s = s.parentId ? outline.find((o) => o.id === s!.parentId) : undefined) scopes.push(s);
  if (scopes.length > 0) {
    const edges = (await store.edgesFrom(scopes.map((s) => s.id), [])).filter((e) => e.confidence !== 'unresolved');
    const targets = await store.getMany([...new Set(edges.map((e) => e.toId))]);
    const named = edges.filter((e) => targets.get(e.toId)?.name === word);
    // A name-only edge may fan out to several same-named targets; trust it only when it is unambiguous (G3).
    const fuzzyHere = named.filter((e) => e.line === line && e.confidence !== 'resolved');
    const fuzzyUnique = new Set(fuzzyHere.map((e) => e.toId)).size === 1 ? fuzzyHere[0] : undefined;
    const pick = named.find((e) => e.line === line && e.confidence === 'resolved') ?? fuzzyUnique ?? named.find((e) => e.confidence === 'resolved');
    const hit = pick && targets.get(pick.toId);
    if (hit) return { symbol: hit, alternatives: 0 };
  }

  const found = await store.lookup(word);
  const cands = Array.isArray(found) ? found : found.candidates;
  if (cands.length === 0) return null;
  if (cands.length === 1) return { symbol: cands[0]!, alternatives: 0 };
  const local = cands.filter((c) => c.file === file);
  if (local.length === 1) return { symbol: local[0]!, alternatives: cands.length - 1 };
  // Ambiguous across files: a name-only guess would mislead (G3), so say so.
  return null;
}

function rank(refs: InsightRef[], recent: readonly string[]): InsightRef[] {
  const recency = new Map(recent.map((f, i) => [f, i]));
  return refs.sort(
    (a, b) =>
      Number(a.fuzzy) - Number(b.fuzzy) ||
      (recency.get(a.file) ?? Infinity) - (recency.get(b.file) ?? Infinity) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line
  );
}

/** One section from edges, collapsed to one ref per related symbol. */
async function section(
  store: CodeStore,
  title: string,
  edges: EdgeRecord[],
  side: 'fromId' | 'toId',
  opts: InsightOptions,
  site: 'edge' | 'decl'
): Promise<InsightSection | null> {
  const kept = edges.filter((e) => e.confidence === 'resolved' || (opts.includeFuzzy && e.confidence === 'fuzzy'));
  if (kept.length === 0) return null;
  const syms = await store.getMany([...new Set(kept.map((e) => e[side]))]);
  const byId = new Map<number, InsightRef>();
  for (const e of kept) {
    const s = syms.get(e[side]);
    if (!s) continue;
    const fuzzy = e.confidence !== 'resolved';
    const prev = byId.get(s.id);
    if (prev && (!prev.fuzzy || fuzzy)) continue;
    // Reference sites live in the `from` symbol's file at e.line.
    const atSite = site === 'edge' && e.line > 0;
    byId.set(s.id, { symbol: s, file: s.file, line: atSite ? e.line : s.startLine, fuzzy });
  }
  if (byId.size === 0) return null;
  return { title, refs: rank([...byId.values()], opts.recentFiles ?? []), sites: kept.length };
}

export async function symbolInsight(store: CodeStore, sym: SymbolRecord, opts: InsightOptions = {}, alternatives = 0): Promise<SymbolInsight> {
  const id = [sym.id];
  const into = (kinds: EdgeKind[]): Promise<EdgeRecord[]> => store.edgesTo(id, kinds);
  const out = (kinds: EdgeKind[]): Promise<EdgeRecord[]> => store.edgesFrom(id, kinds);
  const parts: Array<Promise<InsightSection | null>> = [];

  if (CALLABLE.has(sym.kind)) {
    parts.push(into(['CALLS']).then((e) => section(store, 'Callers', e, 'fromId', opts, 'edge')));
    parts.push(out(['CALLS']).then((e) => section(store, 'Calls', e, 'toId', opts, 'decl')));
  } else if (TYPE.has(sym.kind)) {
    parts.push(out(['EXTENDS', 'IMPLEMENTS']).then((e) => section(store, 'Extends / implements', e, 'toId', opts, 'decl')));
    parts.push(into(['EXTENDS', 'IMPLEMENTS']).then((e) => section(store, 'Subtypes', e, 'fromId', opts, 'decl')));
    parts.push(into(['REFERENCES', 'OF_TYPE', 'RETURNS', 'PARAM']).then((e) => section(store, 'Used by', e, 'fromId', opts, 'edge')));
    parts.push(
      store.membersOf(sym.id).then((ms) =>
        ms.length === 0 ? null : { title: 'Members', sites: ms.length, refs: ms.map((m) => ({ symbol: m, file: m.file, line: m.startLine, fuzzy: false })) }
      )
    );
  } else if (VALUE.has(sym.kind)) {
    parts.push(out(['OF_TYPE']).then((e) => section(store, 'Type', e, 'toId', opts, 'decl')));
    parts.push(into(['READS']).then((e) => section(store, 'Read by', e, 'fromId', opts, 'edge')));
    parts.push(into(['WRITES']).then((e) => section(store, 'Written by', e, 'fromId', opts, 'edge')));
  } else {
    parts.push(into(['IMPORTS', 'DEPENDS_ON', 'REFERENCES']).then((e) => section(store, 'Used by', e, 'fromId', opts, 'edge')));
  }

  const sections = (await Promise.all(parts)).filter((s): s is InsightSection => s !== null);
  return { symbol: sym, alternatives, sections };
}
