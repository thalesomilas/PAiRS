/**
 * Anti-pattern detection over the indexed graph: god class, long method, long
 * parameter list, type-level dependency cycles, deep inheritance, hub symbols,
 * feature envy, data class, refused bequest. No AI: counts and thresholds, each
 * finding carrying the numbers behind it (`evidence`) and a `severity` (the
 * ratio to its threshold, so 100 = at threshold, 200 = twice as bad).
 *
 * Only resolved edges are used (G3) unless `includeFuzzy`. Findings marked
 * `likely` are heuristics (feature envy, data class, refused bequest): they say
 * "worth a look", never "wrong".
 *
 * Pure core: walks the CodeStore interface only (a few bulk queries, then
 * in-memory graph work).
 */

import type { CodeStore } from '../../store/graph/codeStore';
import { isTestPath, type SymbolKind, type SymbolRecord } from '../indexer/types';
import { HIERARCHY_EDGE_KINDS } from './hierarchy';

export type AntiPatternKind =
  | 'god_class'
  | 'long_method'
  | 'long_params'
  | 'type_cycle'
  | 'deep_inheritance'
  | 'hub'
  | 'feature_envy'
  | 'data_class'
  | 'refused_bequest';

export const ANTI_PATTERN_KINDS: readonly AntiPatternKind[] = [
  'god_class', 'long_method', 'long_params', 'type_cycle', 'deep_inheritance', 'hub', 'feature_envy', 'data_class', 'refused_bequest',
];

/** Human label per kind (class-diagram stereotype tag, prose). */
export const ANTI_PATTERN_LABEL: Record<AntiPatternKind, string> = {
  god_class: 'God class',
  long_method: 'Long method',
  long_params: 'Long parameter list',
  type_cycle: 'Type cycle',
  deep_inheritance: 'Deep inheritance',
  hub: 'Hub',
  feature_envy: 'Feature envy',
  data_class: 'Data class',
  refused_bequest: 'Refused bequest',
};

export interface AntiPatternThresholds {
  /** God class: members at or above this, or ... */
  godMembers: number;
  /** ... body lines at or above this, or ... */
  godLines: number;
  /** ... at least `godCoupledMembers` members with fan-in + fan-out of `godCoupling`. */
  godCoupledMembers: number;
  godCoupling: number;
  longMethodLines: number;
  longParams: number;
  inheritanceDepth: number;
  hubFiles: number;
  /** Share of all source files (0..1). */
  hubShare: number;
  /** Feature envy: resolved uses of one other type's members at least this many (and more than own). */
  envyMin: number;
  /** Data class: other types touching its fields. */
  dataClassUsers: number;
  dataClassMinFields: number;
  /** Refused bequest: parent has at least this many methods, subclass overrides this share. */
  bequestParentMethods: number;
  bequestShare: number;
  /** Type cycle: ignore cycles of more types than this (a blob, not a cycle). */
  cycleMaxTypes: number;
}

export const DEFAULT_THRESHOLDS: Readonly<AntiPatternThresholds> = {
  godMembers: 30,
  godLines: 800,
  godCoupledMembers: 20,
  godCoupling: 40,
  longMethodLines: 80,
  longParams: 6,
  inheritanceDepth: 4,
  hubFiles: 25,
  hubShare: 0.15,
  envyMin: 4,
  dataClassUsers: 2,
  dataClassMinFields: 2,
  bequestParentMethods: 4,
  bequestShare: 0.7,
  cycleMaxTypes: 12,
};

export interface AntiPatternFinding {
  kind: AntiPatternKind;
  /** Heuristic (feature envy, data class, refused bequest). */
  likely: boolean;
  /** Ratio to the threshold in percent (100 = at threshold); likely findings are damped. */
  severity: number;
  symbol: SymbolRecord;
  /** The numbers behind it. */
  evidence: string;
}

export interface AntiPatternOptions {
  /** Only findings in files under this directory prefix. */
  path?: string;
  kinds?: readonly AntiPatternKind[];
  limit?: number;
  offset?: number;
  includeFuzzy?: boolean;
  thresholds?: Partial<AntiPatternThresholds>;
}

export interface AntiPatternResult {
  findings: AntiPatternFinding[];
  /** Findings before paging. */
  total: number;
}

// -- Model -------------------------------------------------------------------------------

const TYPE_KINDS: ReadonlySet<SymbolKind> = new Set(['class', 'struct', 'interface', 'trait']);
const CONCRETE_TYPES: ReadonlySet<SymbolKind> = new Set(['class', 'struct']);
const FN_KINDS: ReadonlySet<SymbolKind> = new Set(['function', 'method']);
const USE_KINDS = new Set(['CALLS', 'READS', 'WRITES', 'REFERENCES']);
const BEHAVIOUR = new Set(['CALLS', 'READS', 'WRITES']);
const ctorNames = new Set(['constructor', '__init__', 'new', 'init']);
const accessor = /^(get|set|is|has)[_A-Z]/;

interface Edge { src: number; dst: number; kind: string }

interface Model {
  syms: Map<number, SymbolRecord>;
  edges: Edge[];
  /** type id → direct members. */
  members: Map<number, SymbolRecord[]>;
  /** symbol id → owning type id (itself for a type, its parent for a member), if any. */
  owner: Map<number, number>;
  sourceFiles: number;
}

const rec = (r: Record<string, unknown>): SymbolRecord => ({
  id: r.id as number,
  fileId: 0,
  file: r.file as string,
  name: r.name as string,
  qualified: (r.qualified as string) || (r.name as string),
  kind: r.kind as SymbolKind,
  lang: r.lang as SymbolRecord['lang'],
  startLine: r.startLine as number,
  endLine: r.endLine as number,
  signature: (r.signature as string | null) ?? null,
  doc: null,
  parentId: (r.parentId as number | null) ?? null,
  exported: !!r.exported,
});

async function loadModel(store: CodeStore, includeFuzzy: boolean): Promise<Model> {
  const rows = await store.query(
    "SELECT id,file,name,qualified,kind,lang,startLine,endLine,signature,parentId,exported FROM Symbol WHERE kind != 'module'"
  );
  const syms = new Map<number, SymbolRecord>();
  for (const r of rows) syms.set(r.id as number, rec(r));
  const kinds = [...USE_KINDS, ...HIERARCHY_EDGE_KINDS].map((k) => `'${k}'`).join(',');
  const eRows = await store.query(
    `SELECT src,dst,kind FROM Edge WHERE kind IN (${kinds}) AND test = 0${includeFuzzy ? '' : " AND confidence = 'resolved'"}`
  );
  const edges = eRows.map((r) => ({ src: r.src as number, dst: r.dst as number, kind: r.kind as string }));

  const members = new Map<number, SymbolRecord[]>();
  const owner = new Map<number, number>();
  for (const s of syms.values()) {
    if (TYPE_KINDS.has(s.kind)) owner.set(s.id, s.id);
    else if (s.parentId != null && TYPE_KINDS.has(syms.get(s.parentId)?.kind as SymbolKind)) {
      owner.set(s.id, s.parentId);
      (members.get(s.parentId) ?? members.set(s.parentId, []).get(s.parentId)!).push(s);
    }
  }
  const fc = await store.query("SELECT file FROM Symbol WHERE kind = 'module'");
  const sourceFiles = fc.filter((r) => !isTestPath(r.file as string)).length;
  return { syms, edges, members, owner, sourceFiles };
}

// -- Helpers -----------------------------------------------------------------------------

const lines = (s: SymbolRecord): number => Math.max(1, s.endLine - s.startLine + 1);
const LIKELY_DAMP = 0.7;

/** Parameter count from the leading `(…)` of a signature (top-level commas; self/cls/this skipped). */
export function paramCount(signature: string | null): number {
  if (!signature) return 0;
  const open = signature.indexOf('(');
  if (open < 0) return 0;
  let depth = 0;
  let count = 0;
  let seen = false;
  let first = '';
  const parts: string[] = [];
  for (let i = open + 1; i < signature.length; i++) {
    const c = signature[i]!;
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === '<' ) depth++;
    else if (c === '>' && signature[i - 1] !== '=' && signature[i - 1] !== '-') depth = Math.max(0, depth - 1);
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) break;
      depth--;
    } else if (c === ',' && depth === 0) {
      parts.push(first.trim());
      first = '';
      continue;
    }
    first += c;
  }
  if (first.trim()) parts.push(first.trim());
  for (const p of parts) {
    if (/^(self|cls|this|&self|&mut self|mut self)\b/.test(p)) continue;
    seen = true;
    count++;
  }
  return seen ? count : 0;
}

function sccs(nodes: number[], adj: Map<number, Set<number>>): number[][] {
  const index = new Map<number, number>();
  const low = new Map<number, number>();
  const onStack = new Set<number>();
  const stack: number[] = [];
  const out: number[][] = [];
  let counter = 0;
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work: { v: number; it: Iterator<number> }[] = [];
    const enter = (v: number): void => {
      index.set(v, counter);
      low.set(v, counter++);
      stack.push(v);
      onStack.add(v);
      work.push({ v, it: (adj.get(v) ?? new Set<number>()).values() });
    };
    enter(root);
    while (work.length) {
      const top = work[work.length - 1]!;
      const n = top.it.next();
      if (!n.done) {
        const w = n.value;
        if (!index.has(w)) enter(w);
        else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, index.get(w)!));
      } else {
        work.pop();
        const parent = work[work.length - 1];
        if (parent) low.set(parent.v, Math.min(low.get(parent.v)!, low.get(top.v)!));
        if (low.get(top.v) === index.get(top.v)) {
          const comp: number[] = [];
          let w: number;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
          } while (w !== top.v);
          out.push(comp);
        }
      }
    }
  }
  return out;
}

// -- Detectors ---------------------------------------------------------------------------

type Emit = (kind: AntiPatternKind, likely: boolean, symbol: SymbolRecord, ratio: number, evidence: string) => void;

function detect(m: Model, t: AntiPatternThresholds, want: ReadonlySet<AntiPatternKind>, inScope: (s: SymbolRecord) => boolean, emit: Emit): void {
  const skip = (s: SymbolRecord): boolean => !inScope(s) || isTestPath(s.file);

  // Functions: long method, long params.
  if (want.has('long_method') || want.has('long_params')) {
    for (const s of m.syms.values()) {
      if (!FN_KINDS.has(s.kind) || skip(s)) continue;
      // A function nested in another is part of that body, not a separate smell.
      if (s.parentId != null && FN_KINDS.has(m.syms.get(s.parentId)?.kind as SymbolKind)) continue;
      const n = lines(s);
      if (want.has('long_method') && n >= t.longMethodLines) emit('long_method', false, s, n / t.longMethodLines, `${n} lines (threshold ${t.longMethodLines})`);
      const p = paramCount(s.signature);
      if (want.has('long_params') && p >= t.longParams) emit('long_params', false, s, p / t.longParams, `${p} parameters (threshold ${t.longParams})`);
    }
  }

  // Edges grouped for the type-level detectors.
  const fanIn = new Map<number, Set<number>>();
  const fanOut = new Map<number, Set<number>>();
  const add = (map: Map<number, Set<number>>, k: number, v: number): void => { (map.get(k) ?? map.set(k, new Set()).get(k)!).add(v); };
  const callerFiles = new Map<number, Set<string>>();
  const addFile = (k: number, f: string): void => { (callerFiles.get(k) ?? callerFiles.set(k, new Set()).get(k)!).add(f); };
  for (const e of m.edges) {
    if (!USE_KINDS.has(e.kind)) continue;
    const so = m.owner.get(e.src);
    const dOwner = m.owner.get(e.dst);
    if (dOwner != null && so !== dOwner) add(fanIn, dOwner, e.src);
    if (so != null && dOwner !== so) add(fanOut, so, e.dst);
    if (e.kind === 'CALLS') {
      const f = m.syms.get(e.src)?.file;
      if (f && !isTestPath(f)) addFile(e.dst, f);
    }
  }

  // God class.
  if (want.has('god_class')) {
    for (const [id, mem] of m.members) {
      const s = m.syms.get(id)!;
      if (!CONCRETE_TYPES.has(s.kind) || skip(s)) continue;
      const n = lines(s);
      const coupling = (fanIn.get(id)?.size ?? 0) + (fanOut.get(id)?.size ?? 0);
      const ratio = Math.max(mem.length / t.godMembers, n / t.godLines, mem.length >= t.godCoupledMembers ? coupling / t.godCoupling : 0);
      if (ratio < 1) continue;
      emit('god_class', false, s, ratio, `${mem.length} members, ${n} lines, fan-in ${fanIn.get(id)?.size ?? 0} / fan-out ${fanOut.get(id)?.size ?? 0}`);
    }
  }

  // Hub: called from many files.
  if (want.has('hub')) {
    const need = Math.max(t.hubFiles, Math.ceil(t.hubShare * m.sourceFiles));
    for (const [id, files] of callerFiles) {
      const s = m.syms.get(id);
      if (!s || skip(s) || !(FN_KINDS.has(s.kind) || CONCRETE_TYPES.has(s.kind))) continue;
      if (files.size < need) continue;
      emit('hub', false, s, files.size / need, `called from ${files.size} files (${Math.round((files.size / Math.max(m.sourceFiles, 1)) * 100)}% of ${m.sourceFiles}; threshold ${need})`);
    }
  }

  // Inheritance depth + refused bequest.
  if (want.has('deep_inheritance') || want.has('refused_bequest')) {
    const parents = new Map<number, number[]>();
    const extendsOnly = new Map<number, number[]>();
    for (const e of m.edges) {
      if (e.kind !== 'EXTENDS' && e.kind !== 'IMPLEMENTS') continue;
      if (!(HIERARCHY_EDGE_KINDS as readonly string[]).includes(e.kind)) continue;
      (parents.get(e.src) ?? parents.set(e.src, []).get(e.src)!).push(e.dst);
      if (e.kind === 'EXTENDS') (extendsOnly.get(e.src) ?? extendsOnly.set(e.src, []).get(e.src)!).push(e.dst);
    }
    const memo = new Map<number, number[]>();
    /**
     * Longest ancestor chain (nearest first), cycle-safe. Memoized only when
     * the walk saw the full ancestor set: a chain computed while an ancestor
     * was excluded (on the current path — a cycle) is path-dependent and must
     * not be cached under the node's id alone, or a later caller inherits a
     * truncated chain.
     */
    const chain = (id: number, seen: Set<number>): { best: number[]; complete: boolean } => {
      const hit = memo.get(id);
      if (hit) return { best: hit, complete: true };
      let best: number[] = [];
      let complete = true;
      for (const p of parents.get(id) ?? []) {
        if (p === id) continue;
        if (seen.has(p)) {
          complete = false;
          continue;
        }
        seen.add(p);
        const sub = chain(p, seen);
        seen.delete(p);
        const c = [p, ...sub.best];
        if (!sub.complete) complete = false;
        if (c.length > best.length) best = c;
      }
      if (complete) memo.set(id, best);
      return { best, complete };
    };
    if (want.has('deep_inheritance')) {
      for (const id of parents.keys()) {
        const s = m.syms.get(id);
        if (!s || skip(s)) continue;
        const { best: c } = chain(id, new Set([id]));
        if (c.length >= t.inheritanceDepth) {
          emit('deep_inheritance', false, s, c.length / t.inheritanceDepth, `depth ${c.length}: ${[s, ...c.map((x) => m.syms.get(x)).filter((x): x is SymbolRecord => !!x)].map((x) => x.name).join(' > ')}`);
        }
      }
    }
    if (want.has('refused_bequest')) {
      const methodNames = (id: number): Set<string> =>
        new Set((m.members.get(id) ?? []).filter((x) => x.kind === 'method' && !ctorNames.has(x.name)).map((x) => x.name));
      for (const [id, ps] of extendsOnly) {
        const s = m.syms.get(id);
        if (!s || !CONCRETE_TYPES.has(s.kind) || skip(s)) continue;
        for (const pid of ps) {
          const p = m.syms.get(pid);
          if (!p || !CONCRETE_TYPES.has(p.kind)) continue;
          const pm = methodNames(pid);
          if (pm.size < t.bequestParentMethods) continue;
          const mine = methodNames(id);
          const over = [...pm].filter((n) => mine.has(n));
          if (over.length / pm.size < t.bequestShare) continue;
          emit('refused_bequest', true, s, over.length / pm.size / t.bequestShare, `overrides ${over.length} of ${pm.size} methods of ${p.name}`);
        }
      }
    }
  }

  // Feature envy: a method that uses another type's members more than its own.
  if (want.has('feature_envy')) {
    const per = new Map<number, Map<number, number>>();
    for (const e of m.edges) {
      if (!BEHAVIOUR.has(e.kind)) continue;
      const src = m.syms.get(e.src);
      if (!src || src.kind !== 'method' || ctorNames.has(src.name)) continue;
      const own = m.owner.get(e.src);
      const target = m.owner.get(e.dst);
      // Calls to a type itself (constructor) are not use; an injected interface/trait is delegation, not envy.
      if (own == null || target == null || e.dst === target || !CONCRETE_TYPES.has(m.syms.get(target)!.kind)) continue;
      const row = per.get(e.src) ?? per.set(e.src, new Map()).get(e.src)!;
      row.set(target, (row.get(target) ?? 0) + 1);
    }
    for (const [mid, row] of per) {
      const s = m.syms.get(mid)!;
      if (skip(s)) continue;
      const own = row.get(m.owner.get(mid)!) ?? 0;
      let best = 0;
      let bestId = 0;
      for (const [tid, n] of row) if (tid !== m.owner.get(mid) && n > best) (best = n), (bestId = tid);
      if (best < t.envyMin || best <= own) continue;
      const other = m.syms.get(bestId)!;
      emit('feature_envy', true, s, best / t.envyMin, `${best} uses of ${other.name} members vs ${own} of its own ${m.syms.get(m.owner.get(mid)!)?.name ?? 'type'}`);
    }
  }

  // Data class: only fields and accessors, touched from elsewhere.
  if (want.has('data_class')) {
    for (const [id, mem] of m.members) {
      const s = m.syms.get(id)!;
      if (!CONCRETE_TYPES.has(s.kind) || skip(s)) continue;
      const fields = mem.filter((x) => x.kind === 'field');
      if (fields.length < t.dataClassMinFields) continue;
      const behaviour = mem.filter((x) => FN_KINDS.has(x.kind) && !ctorNames.has(x.name) && !accessor.test(x.name));
      if (behaviour.length > 0) continue;
      const users = new Set<number>();
      const memberIds = new Set(mem.map((x) => x.id));
      for (const e of m.edges) {
        if (!USE_KINDS.has(e.kind) || !memberIds.has(e.dst)) continue;
        const o = m.owner.get(e.src) ?? e.src;
        if (o !== id) users.add(o);
      }
      if (users.size < t.dataClassUsers) continue;
      emit('data_class', true, s, users.size / t.dataClassUsers, `${fields.length} fields, ${mem.length - fields.length} accessor/ctor members, no behaviour; used by ${users.size} other symbols`);
    }
  }

  // Type-level dependency cycles among concrete types in scope.
  if (want.has('type_cycle')) {
    const adj = new Map<number, Set<number>>();
    const nodes = new Set<number>();
    for (const e of m.edges) {
      if (!USE_KINDS.has(e.kind)) continue;
      const a = m.owner.get(e.src);
      const b = m.owner.get(e.dst);
      if (a == null || b == null || a === b) continue;
      const sa = m.syms.get(a)!;
      const sb = m.syms.get(b)!;
      if (!CONCRETE_TYPES.has(sa.kind) || !CONCRETE_TYPES.has(sb.kind) || skip(sa) || skip(sb)) continue;
      add(adj, a, b);
      nodes.add(a);
      nodes.add(b);
    }
    for (const comp of sccs([...nodes], adj)) {
      if (comp.length < 2 || comp.length > t.cycleMaxTypes) continue;
      const syms = comp.map((id) => m.syms.get(id)!).sort((x, y) => x.name.localeCompare(y.name, 'en'));
      emit('type_cycle', false, syms[0]!, comp.length / t.cycleMaxTypes, `${comp.length} types reference each other: ${syms.map((x) => x.name).join(' <-> ')}`);
    }
  }
}

function build(findings: AntiPatternFinding[]): (kind: AntiPatternKind, likely: boolean, symbol: SymbolRecord, ratio: number, evidence: string) => void {
  return (kind, likely, symbol, ratio, evidence) => {
    findings.push({ kind, likely, symbol, severity: Math.round(ratio * 100 * (likely ? LIKELY_DAMP : 1)), evidence });
  };
}

const bySeverity = (a: AntiPatternFinding, b: AntiPatternFinding): number =>
  b.severity - a.severity || a.symbol.file.localeCompare(b.symbol.file, 'en') || a.symbol.startLine - b.symbol.startLine;

// -- API ---------------------------------------------------------------------------------

/** Anti-patterns across the workspace (or under `path`), most severe first. */
export async function antiPatterns(store: CodeStore, opts: AntiPatternOptions = {}): Promise<AntiPatternResult> {
  const t = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
  const want = new Set<AntiPatternKind>(opts.kinds?.length ? opts.kinds : ANTI_PATTERN_KINDS);
  const prefix = opts.path?.replace(/^\.\//, '');
  const m = await loadModel(store, !!opts.includeFuzzy);
  const found: AntiPatternFinding[] = [];
  detect(m, t, want, (s) => !prefix || s.file.startsWith(prefix), build(found));
  found.sort(bySeverity);
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = opts.limit ?? found.length;
  return { findings: found.slice(offset, offset + limit), total: found.length };
}

/** Anti-patterns of one symbol (a type, or a function/method). */
export async function typeAntiPatterns(store: CodeStore, seed: SymbolRecord, opts: Pick<AntiPatternOptions, 'includeFuzzy' | 'thresholds'> = {}): Promise<AntiPatternFinding[]> {
  const t = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
  const m = await loadModel(store, !!opts.includeFuzzy);
  const found: AntiPatternFinding[] = [];
  const emit = build(found);
  detect(m, t, new Set(ANTI_PATTERN_KINDS), () => true, (k, l, s, r, e) => {
    if (s.id === seed.id) emit(k, l, s, r, e);
  });
  // A cycle is reported on one member; show it on every member.
  const cyc = new Set(found.map((f) => f.kind));
  if (!cyc.has('type_cycle') && CONCRETE_TYPES.has(seed.kind)) {
    detect(m, t, new Set<AntiPatternKind>(['type_cycle']), () => true, (k, l, _s, r, e) => {
      if (e.includes(seed.name)) emit(k, l, seed, r, e);
    });
  }
  return found.sort(bySeverity);
}

/** `God class, Type cycle` for a stereotype tag. */
export const antiPatternLabel = (f: readonly AntiPatternFinding[]): string => [...new Set(f.map((x) => `⚠ ${ANTI_PATTERN_LABEL[x.kind]}${x.likely ? '?' : ''}`))].join(' · ');

/** `God class (31 members, …); …` for prose. */
export const antiPatternProse = (f: readonly AntiPatternFinding[]): string => f.map((x) => `${ANTI_PATTERN_LABEL[x.kind]}${x.likely ? ' (likely)' : ''}: ${x.evidence}`).join('; ');
