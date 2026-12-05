/**
 * Relation graph for the "PAiRS Relations" window (Source Insight-style
 * relation window): a two-sided tree around one symbol.
 *
 *   in-side (left)  ── who depends on it ──▶  CENTER  ── what it depends on ──▶  out-side (right)
 *
 * Every arrow reads "A depends on B", so the whole diagram flows left → right:
 *   function/method/macro   callers            → fn  → callees
 *   class/struct/interface  subtypes, users    → T   → supertypes
 *   field/var/const/param   readers, writers   → v   → its type
 *   module                  importers          → m   → imports
 * Deeper levels use the same rule for each node's own kind, so a caller's
 * column continues with *its* callers, a subtype's with its subtypes.
 *
 * Editor-agnostic and cheap: one batched edge query per level and side (plus
 * one to count what lies beyond the last level), resolved edges only unless
 * fuzzy is asked for (G3), a per-node fan-out cap and a total node cap.
 */

import type { CodeStore } from '../../store/graph/codeStore';
import { isTestPath, type EdgeKind, type EdgeRecord, type SymbolKind, type SymbolRecord } from '../indexer/types';

export type RelSide = 'in' | 'out';
/** How a node relates to its parent (drives the connector color). */
export type RelKind = 'calls' | 'extends' | 'implements' | 'uses' | 'reads' | 'writes' | 'type' | 'imports';

export interface RelNode {
  /** Unique within one graph: `c` (center), `i3` / `o0` (first level), `i3.1` (deeper). */
  key: string;
  parent?: string;
  side: 'center' | RelSide;
  depth: number;
  id: number;
  name: string;
  qualified?: string;
  kind: SymbolKind;
  /** Declaration (workspace-relative, 1-based). */
  file: string;
  line: number;
  /** Relation to the parent node. */
  rel?: RelKind;
  /** Where the relation is written (e.g. the call site), when known. */
  site?: { file: string; line: number };
  /** Reference sites collapsed into this node. */
  sites?: number;
  fuzzy?: true;
  /** Every reference site is in a test file (ranked last, drawn dimmer). */
  test?: true;
  /** Already on the path to the center: shown, never expanded (cycle / recursion). */
  recursive?: true;
  /** Distinct relations beyond this node, counted for nodes on the last level only. */
  more?: number;
  /** Relations dropped by the fan-out cap (set on the parent). */
  hidden?: number;
}

export interface RelGraph {
  center: RelNode;
  nodes: RelNode[];
  /** Column titles, e.g. "Callers" / "Calls". */
  inTitle: string;
  outTitle: string;
  /** Direct relation counts of the center. */
  inCount: number;
  outCount: number;
  /** Center relations dropped by the fan-out cap, per side. */
  inHidden?: number;
  outHidden?: number;
  /** The total node cap was reached. */
  truncated?: true;
  /** Enclosing type of a member and what it extends/implements (class context for a method/field). */
  owner?: RelOwner;
}

export interface RelOwner {
  id: number;
  name: string;
  qualified?: string;
  kind: SymbolKind;
  file: string;
  line: number;
  bases: { id: number; name: string; kind: SymbolKind; rel: 'extends' | 'implements'; fuzzy?: true }[];
  /** Direct bases beyond the cap. */
  moreBases?: number;
}

export interface RelOptions {
  /** Levels per side (1–6). Default 2. */
  depth?: number;
  /** Children shown per node before "+N more". Default 12. */
  maxPerNode?: number;
  /** Hard cap on nodes in one graph. Default 400. */
  maxNodes?: number;
  includeFuzzy?: boolean;
}

const CALLABLE: ReadonlySet<SymbolKind> = new Set(['function', 'method', 'macro']);
const TYPE: ReadonlySet<SymbolKind> = new Set(['class', 'struct', 'interface', 'trait', 'enum', 'impl']);
const VALUE: ReadonlySet<SymbolKind> = new Set(['field', 'var', 'param', 'const', 'static']);

type Group = 'callable' | 'type' | 'value' | 'other';
const groupOf = (k: SymbolKind): Group => (CALLABLE.has(k) ? 'callable' : TYPE.has(k) ? 'type' : VALUE.has(k) ? 'value' : 'other');

const RELATIONS: Record<Group, Record<RelSide, EdgeKind[]>> = {
  callable: { in: ['CALLS'], out: ['CALLS'] },
  type: { in: ['EXTENDS', 'IMPLEMENTS', 'REFERENCES', 'OF_TYPE', 'RETURNS', 'PARAM'], out: ['EXTENDS', 'IMPLEMENTS'] },
  value: { in: ['WRITES', 'READS'], out: ['OF_TYPE'] },
  other: { in: ['IMPORTS', 'DEPENDS_ON', 'REFERENCES'], out: ['IMPORTS', 'DEPENDS_ON'] },
};

const TITLES: Record<Group, [string, string]> = {
  callable: ['Callers', 'Calls'],
  type: ['Subtypes & users', 'Extends / implements'],
  value: ['Read & written by', 'Type'],
  other: ['Used by', 'Uses'],
};

/** Edge kinds this node follows on `side`. */
export function relationsFor(kind: SymbolKind, side: RelSide): EdgeKind[] {
  return RELATIONS[groupOf(kind)][side];
}

function relOf(edge: EdgeKind, side: RelSide): RelKind {
  switch (edge) {
    case 'CALLS':
      return 'calls';
    case 'EXTENDS':
      return 'extends';
    case 'IMPLEMENTS':
      return 'implements';
    case 'READS':
      return 'reads';
    case 'WRITES':
      return 'writes';
    case 'OF_TYPE':
      return side === 'out' ? 'type' : 'uses';
    case 'IMPORTS':
    case 'DEPENDS_ON':
      return 'imports';
    default:
      return 'uses';
  }
}

/** When one symbol relates through several edge kinds, the strongest names the connector. */
const REL_RANK: Record<RelKind, number> = { calls: 0, writes: 1, reads: 2, extends: 3, implements: 4, type: 5, imports: 6, uses: 7 };

/** A node whose relations are still to be fetched. */
export interface Frontier {
  key: string;
  id: number;
  kind: SymbolKind;
  file: string;
  side: RelSide;
  depth: number;
  /** Symbol ids from the center to this node (inclusive) — cycle guard. */
  path: readonly number[];
}

interface Ctx {
  store: CodeStore;
  includeFuzzy: boolean;
  maxPerNode: number;
  budget: number;
}

const childKey = (parent: Frontier, i: number): string => (parent.key === 'c' ? `${parent.side === 'in' ? 'i' : 'o'}${i}` : `${parent.key}.${i}`);

function kept(edges: EdgeRecord[], includeFuzzy: boolean): EdgeRecord[] {
  return edges.filter((e) => e.confidence === 'resolved' || (includeFuzzy && e.confidence === 'fuzzy'));
}

/** Edges for a frontier, one query per distinct relation set (usually one). */
async function edgesFor(ctx: Ctx, frontier: readonly Frontier[], side: RelSide): Promise<EdgeRecord[]> {
  const bySet = new Map<string, { kinds: EdgeKind[]; ids: Set<number> }>();
  for (const f of frontier) {
    const kinds = relationsFor(f.kind, side);
    const k = kinds.join(',');
    const g = bySet.get(k) ?? { kinds, ids: new Set<number>() };
    g.ids.add(f.id);
    bySet.set(k, g);
  }
  const all = await Promise.all(
    [...bySet.values()].map(async (g) => {
      const ids = [...g.ids];
      const edges = side === 'in' ? await ctx.store.edgesTo(ids, g.kinds) : await ctx.store.edgesFrom(ids, g.kinds);
      return kept(edges, ctx.includeFuzzy);
    })
  );
  return all.flat();
}

interface Child {
  sym: SymbolRecord;
  rel: RelKind;
  fuzzy: boolean;
  sites: number;
  test: boolean;
  site?: { file: string; line: number };
}

/** One level: the children of every frontier node, ranked and capped. */
async function level(ctx: Ctx, frontier: readonly Frontier[], side: RelSide, limit: number): Promise<Map<string, { children: Child[]; hidden: number }>> {
  const out = new Map<string, { children: Child[]; hidden: number }>();
  if (frontier.length === 0) return out;
  const edges = await edgesFor(ctx, frontier, side);
  const near = (e: EdgeRecord): number => (side === 'in' ? e.toId : e.fromId);
  const far = (e: EdgeRecord): number => (side === 'in' ? e.fromId : e.toId);
  const syms = await ctx.store.getMany([...new Set(edges.map(far))]);
  const byNear = new Map<number, EdgeRecord[]>();
  for (const e of edges) {
    const list = byNear.get(near(e));
    if (list) list.push(e);
    else byNear.set(near(e), [e]);
  }
  for (const f of frontier) {
    const allowed = new Set(relationsFor(f.kind, side));
    const merged = new Map<number, Child>();
    for (const e of byNear.get(f.id) ?? []) {
      if (!allowed.has(e.kind)) continue;
      const sym = syms.get(far(e));
      if (!sym || sym.id === f.id) continue;
      const rel = relOf(e.kind, side);
      const fuzzy = e.confidence !== 'resolved';
      // Reference sites live in the `from` symbol's file.
      const fromFile = side === 'in' ? sym.file : f.file;
      const site = e.line > 0 ? { file: fromFile, line: e.line } : undefined;
      const prev = merged.get(sym.id);
      if (!prev) {
        // The edge flag is not set for every edge kind; the path rule is.
        merged.set(sym.id, { sym, rel, fuzzy, sites: 1, site, test: e.test || isTestPath(sym.file) });
        continue;
      }
      prev.sites++;
      prev.test = prev.test && (e.test || isTestPath(sym.file));
      if (REL_RANK[rel] < REL_RANK[prev.rel]) prev.rel = rel;
      if (prev.fuzzy && !fuzzy) {
        prev.fuzzy = false;
        prev.site = site;
      } else if (site && prev.site && prev.fuzzy === fuzzy && site.line < prev.site.line) prev.site = site;
    }
    const ranked = [...merged.values()].sort(
      (a, b) =>
        Number(a.fuzzy) - Number(b.fuzzy) ||
        Number(a.test) - Number(b.test) ||
        REL_RANK[a.rel] - REL_RANK[b.rel] ||
        Number(b.sym.file === f.file) - Number(a.sym.file === f.file) ||
        a.sym.name.localeCompare(b.sym.name) ||
        a.sym.file.localeCompare(b.sym.file) ||
        a.sym.startLine - b.sym.startLine
    );
    out.set(f.key, { children: ranked.slice(0, limit), hidden: Math.max(0, ranked.length - limit) });
  }
  return out;
}

function toNode(c: Child, key: string, parent: Frontier, recursive: boolean): RelNode {
  const n: RelNode = {
    key,
    parent: parent.key,
    side: parent.side,
    depth: parent.depth + 1,
    id: c.sym.id,
    name: c.sym.name,
    kind: c.sym.kind,
    file: c.sym.file,
    line: c.sym.startLine,
    rel: c.rel,
  };
  if (c.sym.qualified && c.sym.qualified !== c.sym.name) n.qualified = c.sym.qualified;
  if (c.site) n.site = c.site;
  if (c.sites > 1) n.sites = c.sites;
  if (c.fuzzy) n.fuzzy = true;
  if (c.test) n.test = true;
  if (recursive) n.recursive = true;
  return n;
}

/**
 * Grow `levels` levels below each frontier node (all on one side). Nodes on
 * the last level get `more` (how many further relations exist). Returns the
 * new nodes, parents' `hidden` counts and whether the node budget ran out.
 */
export async function growSide(
  store: CodeStore,
  start: readonly Frontier[],
  levels: number,
  opts: RelOptions & { limit?: number } = {}
): Promise<{ nodes: RelNode[]; hidden: Map<string, number>; truncated: boolean }> {
  const ctx: Ctx = {
    store,
    includeFuzzy: opts.includeFuzzy ?? false,
    maxPerNode: opts.limit ?? opts.maxPerNode ?? 12,
    budget: opts.maxNodes ?? 400,
  };
  const nodes: RelNode[] = [];
  const hidden = new Map<string, number>();
  let truncated = false;
  let frontier = [...start];
  for (let d = 0; d < levels && frontier.length > 0; d++) {
    const side = frontier[0]!.side;
    const res = await level(ctx, frontier, side, ctx.maxPerNode);
    const next: Frontier[] = [];
    for (const f of frontier) {
      const r = res.get(f.key);
      if (!r) continue;
      let dropped = r.hidden;
      r.children.forEach((c, i) => {
        if (ctx.budget <= 0) {
          dropped++;
          truncated = true;
          return;
        }
        ctx.budget--;
        const recursive = f.path.includes(c.sym.id);
        const node = toNode(c, childKey(f, i), f, recursive);
        nodes.push(node);
        if (!recursive) next.push({ key: node.key, id: node.id, kind: node.kind, file: node.file, side, depth: node.depth, path: [...f.path, node.id] });
      });
      if (dropped > 0) hidden.set(f.key, dropped);
    }
    frontier = next;
  }
  // Count what lies beyond the last level, so the window can offer "+".
  if (frontier.length > 0) {
    const side = frontier[0]!.side;
    const edges = await edgesFor(ctx, frontier, side);
    const byNode = new Map<number, Set<number>>();
    for (const e of edges) {
      const near = side === 'in' ? e.toId : e.fromId;
      const far = side === 'in' ? e.fromId : e.toId;
      if (near === far) continue;
      const s = byNode.get(near) ?? new Set<number>();
      s.add(far);
      byNode.set(near, s);
    }
    const byKey = new Map(nodes.map((n) => [n.key, n]));
    for (const f of frontier) {
      const n = byKey.get(f.key);
      const allowed = new Set(relationsFor(f.kind, side));
      if (!n || allowed.size === 0) continue;
      // Re-filter by this node's own relation set (several sets share a query).
      const far = edges.filter((e) => (side === 'in' ? e.toId : e.fromId) === f.id && allowed.has(e.kind));
      const count = new Set(far.map((e) => (side === 'in' ? e.fromId : e.toId))).size;
      if (count > 0) n.more = count;
    }
  }
  return { nodes, hidden, truncated };
}

/** The two-sided tree around `sym`. */
export async function relationGraph(store: CodeStore, sym: SymbolRecord, opts: RelOptions = {}): Promise<RelGraph> {
  const depth = Math.min(6, Math.max(1, Math.floor(opts.depth ?? 2)));
  const maxNodes = opts.maxNodes ?? 400;
  const center: RelNode = { key: 'c', side: 'center', depth: 0, id: sym.id, name: sym.name, kind: sym.kind, file: sym.file, line: sym.startLine };
  if (sym.qualified && sym.qualified !== sym.name) center.qualified = sym.qualified;
  const root = (side: RelSide): Frontier => ({ key: 'c', id: sym.id, kind: sym.kind, file: sym.file, side, depth: 0, path: [sym.id] });

  // Split the budget so a huge caller fan-in cannot starve the callee side.
  const [left, right] = await Promise.all([
    growSide(store, [root('in')], depth, { ...opts, maxNodes: Math.ceil(maxNodes / 2) }),
    growSide(store, [root('out')], depth, { ...opts, maxNodes: Math.floor(maxNodes / 2) }),
  ]);
  const [inTitle, outTitle] = TITLES[groupOf(sym.kind)];
  const nodes = [...left.nodes, ...right.nodes];
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  for (const res of [left, right]) {
    for (const [key, h] of res.hidden) {
      const n = byKey.get(key);
      if (n) n.hidden = h;
    }
  }
  const inHidden = left.hidden.get('c') ?? 0;
  const outHidden = right.hidden.get('c') ?? 0;
  const g: RelGraph = {
    center,
    nodes,
    inTitle,
    outTitle,
    inCount: left.nodes.filter((n) => n.parent === 'c').length + inHidden,
    outCount: right.nodes.filter((n) => n.parent === 'c').length + outHidden,
  };
  if (inHidden) g.inHidden = inHidden;
  if (outHidden) g.outHidden = outHidden;
  if (left.truncated || right.truncated) g.truncated = true;
  const owner = await ownerOf(store, sym, opts.includeFuzzy ?? false);
  if (owner) g.owner = owner;
  return g;
}

const OWNER_BASES = 6;

/** The enclosing type of a member, with its direct bases: two cheap indexed lookups, only for members. */
async function ownerOf(store: CodeStore, sym: SymbolRecord, includeFuzzy: boolean): Promise<RelOwner | undefined> {
  if (sym.parentId == null || TYPE.has(sym.kind)) return undefined;
  const parent = await store.get(sym.parentId);
  if (!parent || !TYPE.has(parent.kind)) return undefined;
  const edges = kept(await store.edgesFrom([parent.id], ['EXTENDS', 'IMPLEMENTS']), includeFuzzy).filter((e) => e.toId !== parent.id);
  const syms = await store.getMany([...new Set(edges.map((e) => e.toId))]);
  const seen = new Set<number>();
  const bases: RelOwner['bases'] = [];
  for (const e of edges) {
    const b = syms.get(e.toId);
    if (!b || seen.has(b.id)) continue;
    seen.add(b.id);
    bases.push({ id: b.id, name: b.name, kind: b.kind, rel: e.kind === 'IMPLEMENTS' ? 'implements' : 'extends', ...(e.confidence !== 'resolved' ? { fuzzy: true as const } : {}) });
  }
  const o: RelOwner = { id: parent.id, name: parent.name, kind: parent.kind, file: parent.file, line: parent.startLine, bases: bases.slice(0, OWNER_BASES) };
  if (parent.qualified && parent.qualified !== parent.name) o.qualified = parent.qualified;
  if (bases.length > OWNER_BASES) o.moreBases = bases.length - OWNER_BASES;
  return o;
}

/**
 * Children of one node (the window's "+" button): `levels` more levels, or
 * with `all` its full first level (up to 200) for "+N more".
 */
export async function expandNode(
  store: CodeStore,
  node: Frontier,
  opts: RelOptions & { levels?: number; all?: boolean } = {}
): Promise<{ nodes: RelNode[]; hidden: Map<string, number>; truncated: boolean }> {
  return growSide(store, [node], opts.all ? 1 : Math.min(6, Math.max(1, opts.levels ?? 1)), {
    ...opts,
    limit: opts.all ? 200 : opts.maxPerNode,
    maxNodes: opts.all ? 200 : (opts.maxNodes ?? 200),
  });
}
