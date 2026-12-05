/**
 * callPath: compact call structure with no AI needed.
 *
 *  - `callerTree`: who calls X, up to N levels, as a tree (callers of callers).
 *  - `callPaths`: the shortest call paths from an entry symbol to X.
 *
 * Both walk CALLS edges only, a whole level per store round-trip. Fuzzy edges
 * are excluded unless asked for (G3) and carried as `fuzzy` flags when kept.
 * Pure core: CodeStore interface only.
 */

import type { CodeStore } from '../../store/graph/codeStore';
import type { EdgeRecord, SymbolRecord } from '../indexer/types';

export interface CallerNode {
  symbol: SymbolRecord;
  /** Edge to the parent was name-only. */
  fuzzy: boolean;
  /** Already expanded elsewhere in this tree (or a cycle): not expanded again. */
  seen: boolean;
  children: CallerNode[];
  /** Callers dropped by the per-node fan cap. */
  more: number;
}

export interface CallerTree {
  root: SymbolRecord;
  roots: CallerNode[];
  rootMore: number;
  /** Nodes in the tree (excluding the root). */
  count: number;
  /** Nodes dropped by the total cap or per-node caps. */
  omitted: number;
  /** Walk stopped at `depth` with callers still beyond it. */
  depthLimited: boolean;
}

export interface CallOpts {
  depth: number;
  /** Total node/path cap. */
  limit: number;
  includeFuzzy: boolean;
  includeTests: boolean;
  /** Extra paths probed past `limit` to count "+N more" (default PATH_PROBE_CAP). */
  probeCap?: number;
}

/** Further paths counted beyond `limit`; past this the overflow is reported as "N+". */
export const PATH_PROBE_CAP = 1000;

/** Callers kept per node before "+N more". */
export const FAN_CAP = 8;

const keep = (e: EdgeRecord, o: CallOpts): boolean => (o.includeFuzzy || e.confidence !== 'fuzzy') && (o.includeTests || !e.test);

export async function callerTree(store: CodeStore, target: SymbolRecord, o: CallOpts): Promise<CallerTree> {
  const rootNode: CallerNode = { symbol: target, fuzzy: false, seen: false, children: [], more: 0 };
  const expanded = new Set<number>([target.id]);
  let level: CallerNode[] = [rootNode];
  let count = 0;
  let omitted = 0;
  let depthLimited = false;

  for (let d = 1; level.length > 0; d++) {
    const edges = await store.edgesTo(
      level.map((n) => n.symbol.id),
      ['CALLS']
    );
    const byTarget = new Map<number, EdgeRecord[]>();
    for (const e of edges) {
      if (!keep(e, o) || e.fromId === e.toId) continue;
      let l = byTarget.get(e.toId);
      if (!l) byTarget.set(e.toId, (l = []));
      l.push(e);
    }
    if (d > o.depth) {
      depthLimited = level.some((n) => byTarget.has(n.symbol.id));
      break;
    }
    const syms = await store.getMany([...new Set(edges.map((e) => e.fromId))]);
    const next: CallerNode[] = [];
    for (const parent of level) {
      // Distinct callers, resolved edges first so a fuzzy duplicate never hides a resolved one.
      const best = new Map<number, EdgeRecord>();
      for (const e of byTarget.get(parent.symbol.id) ?? []) {
        const prior = best.get(e.fromId);
        if (!prior || (prior.confidence === 'fuzzy' && e.confidence !== 'fuzzy')) best.set(e.fromId, e);
      }
      const rows = [...best.values()]
        .map((e) => ({ e, s: syms.get(e.fromId) }))
        .filter((x): x is { e: EdgeRecord; s: SymbolRecord } => !!x.s)
        .sort((a, b) => a.s.file.localeCompare(b.s.file, 'en') || a.s.startLine - b.s.startLine);
      const room = Math.max(0, Math.min(FAN_CAP, o.limit - count));
      for (const { e, s } of rows.slice(0, room)) {
        const seen = expanded.has(s.id);
        const node: CallerNode = { symbol: s, fuzzy: e.confidence === 'fuzzy', seen, children: [], more: 0 };
        parent.children.push(node);
        count++;
        if (!seen) {
          expanded.add(s.id);
          next.push(node);
        }
      }
      const dropped = rows.length - room;
      if (dropped > 0) {
        parent.more = dropped;
        omitted += dropped;
      }
    }
    level = next;
  }
  return { root: target, roots: rootNode.children, rootMore: rootNode.more, count, omitted, depthLimited };
}

export interface CallPath {
  /** Entry first, target last. */
  nodes: SymbolRecord[];
  /** fuzzy[i] is true when the edge nodes[i] -> nodes[i+1] is name-only. */
  fuzzy: boolean[];
}

export interface CallPaths {
  from: SymbolRecord;
  to: SymbolRecord;
  paths: CallPath[];
  /** Further shortest paths beyond `limit`. */
  more: number;
  /** `more` is a lower bound (the probe cap was hit). */
  moreCapped: boolean;
  /** Length (edges) of the shortest path, 0 when none. */
  hops: number;
  /** Search ran to the depth cap without reaching the target. */
  depthLimited: boolean;
}

/** Visited-set cap: keeps a hub-heavy graph from turning one query into a full-graph walk. */
const VISIT_CAP = 20000;

export async function callPaths(store: CodeStore, from: SymbolRecord, to: SymbolRecord, o: CallOpts): Promise<CallPaths> {
  const empty = (depthLimited: boolean): CallPaths => ({ from, to, paths: [], more: 0, moreCapped: false, hops: 0, depthLimited });
  if (from.id === to.id) return empty(false);
  // parents[id] = predecessors one hop closer to `from` (all of them: every shortest path is kept),
  // each mapped to "that edge is fuzzy".
  const dist = new Map<number, number>([[from.id, 0]]);
  const parents = new Map<number, Map<number, boolean>>();
  let frontier = [from.id];
  let hops = 0;
  for (let d = 1; d <= o.depth && frontier.length > 0 && dist.size < VISIT_CAP; d++) {
    const edges = await store.edgesFrom(frontier, ['CALLS']);
    const next = new Set<number>();
    for (const e of edges) {
      if (!keep(e, o) || e.fromId === e.toId) continue;
      const known = dist.get(e.toId);
      if (known !== undefined && known < d) continue;
      dist.set(e.toId, d);
      let p = parents.get(e.toId);
      if (!p) parents.set(e.toId, (p = new Map()));
      const fz = e.confidence === 'fuzzy';
      p.set(e.fromId, (p.get(e.fromId) ?? true) && fz);
      next.add(e.toId);
    }
    if (next.has(to.id)) {
      hops = d;
      break;
    }
    frontier = [...next];
  }
  if (hops === 0) return empty(true);

  // Enumerate shortest paths back from the target; cap the work at limit + probe cap.
  const chains: { ids: number[]; fuzzy: boolean[] }[] = [];
  const cap = o.limit + (o.probeCap ?? PATH_PROBE_CAP);
  const walk = (id: number, ids: number[], fz: boolean[]): void => {
    if (chains.length >= cap) return;
    if (id === from.id) {
      chains.push({ ids: [...ids].reverse(), fuzzy: [...fz].reverse() });
      return;
    }
    // Resolved predecessors first so the cap keeps the most trustworthy paths.
    const preds = [...(parents.get(id) ?? [])].sort((a, b) => Number(a[1]) - Number(b[1]));
    for (const [p, f] of preds) {
      ids.push(p);
      fz.push(f);
      walk(p, ids, fz);
      ids.pop();
      fz.pop();
    }
  };
  walk(to.id, [to.id], []);
  const shown = chains.slice(0, o.limit);
  const syms = await store.getMany([...new Set(shown.flatMap((c) => c.ids))]);
  const paths: CallPath[] = [];
  for (const c of shown) {
    const nodes = c.ids.map((i) => syms.get(i));
    if (nodes.every((n): n is SymbolRecord => !!n)) paths.push({ nodes, fuzzy: c.fuzzy });
  }
  return { from, to, paths, more: chains.length - shown.length, moreCapped: chains.length >= cap, hops, depthLimited: false };
}
