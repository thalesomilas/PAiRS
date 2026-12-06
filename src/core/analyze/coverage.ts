/**
 * Static test-reachability ("coverage") analysis with a confidence score.
 * Editor-agnostic.
 *
 * Every function/method gets the confidence that some test really runs it:
 * the best product of step weights along a path from test code (Edge.test=1)
 * through non-test code, at most `maxDepth` calls deep. Steps and weights:
 *   call      a resolved CALLS edge (also `new X()`: a CALLS edge to class X)
 *   value     a function handed over as a value (`xs.sort(byRank)`): it runs
 *             only if the receiver calls it
 *   nested    a nested function/closure of a reached function: it may be an
 *             error handler that never runs
 *   dispatch  a reached interface/base method passes to same-named methods of
 *             implementing/extending types, split over how many there are
 *   ctor      a reached class's constructor (instantiating runs it)
 *   fuzzy     a name-only (unverified) call: never enough on its own
 * `covered` needs confidence >= COVERED_AT; any lower path is `uncertain`,
 * so a doubtful case is never reported as covered.
 * Interface method signatures (no body) are not counted; host entry points
 * (`main`, `activate`, ...) no code calls are `entry`. Test code is File.test
 * (path rule or test-framework import). An estimate, not line coverage.
 */
import type { CodeStore } from '../../store/graph/codeStore';
import { ENTRY_POINT_NAMES } from '../indexer/types';
import { moduleKeyOf } from './moduleMap';

export type Reach = 'covered' | 'uncertain' | 'none' | 'entry';
export type Step = 'call' | 'value' | 'nested' | 'dispatch' | 'ctor' | 'fuzzy';
export const REACHES: readonly Reach[] = ['covered', 'uncertain', 'none', 'entry'];

/** Weight of one step: the chance it passes "a test runs this" on to the next symbol. */
// Calibrated against a V8 function-coverage run of this repo's own tests
// (798 functions): of the symbols reached through a fuzzy call made by a test
// 5/9 ran, through a fuzzy call deeper in production code 7/94; nested 23/24;
// passed as value 6/7; dispatch 22/25. With COVERED_AT = 0.9, 97.5% of
// "covered" claims ran; the rest are calls made only on error paths, which a
// call graph without branch information cannot tell apart.
export const STEP_WEIGHT: Record<Exclude<Step, 'dispatch'>, number> & { fuzzyFromTest: number; dispatch: (implementations: number) => number } = {
  call: 0.97,
  value: 0.85,
  nested: 0.9,
  ctor: 1,
  fuzzy: 0.1,
  fuzzyFromTest: 0.5,
  dispatch: (n) => 0.95 / Math.max(1, n),
};
/** Minimum confidence to report a symbol as covered: below it, it is "uncertain". */
export const COVERED_AT = 0.9;

export interface CoverageOptions {
  pathPrefix?: string;
  maxDepth?: number;
  exportedOnly?: boolean;
  status?: Reach[];
  limit?: number;
}
export interface SymbolCoverage {
  id: number;
  name: string;
  qualified: string;
  kind: string;
  file: string;
  line: number;
  exported: boolean;
  reach: Reach;
  /** 0..1: estimated chance a test runs it (0 when no path exists). */
  confidence: number;
  /** Calls between the test and this symbol on the best path (1 = a test calls it); null when not reached. */
  depth: number | null;
  /** Best path, test first: names of the symbols it goes through (ends with this one). Empty when not reached. */
  path: string[];
  /** Steps of `path` after the test (same length as path - 1). */
  steps: Step[];
  callers: number;
}
export interface ModuleCoverage {
  module: string;
  total: number;
  covered: number;
  uncertain: number;
  none: number;
  entry: number;
  coveredRatio: number;
}
export interface CoverageReport {
  basis: 'static';
  coveredAt: number;
  maxDepth: number;
  /**
   * coveredRatio = covered / (total - entry); expected = sum of confidences
   * over the same population (the estimated number really run by tests).
   */
  totals: { total: number; covered: number; uncertain: number; none: number; entry: number; coveredRatio: number; expected: number };
  modules: ModuleCoverage[];
  /** The path prefix the report covers, or null for the whole workspace. */
  scope: string | null;
  symbols: SymbolCoverage[];
  /** Symbols matching the filters before `limit` was applied. */
  matched: number;
  truncated: boolean;
}

interface Hit { p: number; depth: number; from: number | null; step: Step | null; testName?: string }

/** Max-heap on confidence, for the best-first (Dijkstra-style) walk. */
class Heap {
  private a: { id: number; p: number }[] = [];
  get size() { return this.a.length; }
  insert(x: { id: number; p: number }) {
    const a = this.a;
    a.push(x);
    for (let i = a.length - 1; i > 0; ) {
      const j = (i - 1) >> 1;
      if (a[j]!.p >= a[i]!.p) break;
      [a[i], a[j]] = [a[j]!, a[i]!];
      i = j;
    }
  }
  popMax() {
    const a = this.a;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.p > a[m]!.p) m = l;
        if (r < a.length && a[r]!.p > a[m]!.p) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m]!, a[i]!];
        i = m;
      }
    }
    return top;
  }
}

const ratio = (n: number, total: number) => (total === 0 ? 0 : n / total);
const addTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => (m.get(k) ?? m.set(k, []).get(k)!).push(v);

export async function staticCoverage(store: CodeStore, opts: CoverageOptions = {}): Promise<CoverageReport> {
  const maxDepth = Math.min(12, Math.max(1, Math.floor(opts.maxDepth ?? 6)));
  const limit = Math.max(0, opts.limit ?? 15);

  // Symbols the walk can pass through.
  const sym = new Map<number, { name: string; qualified: string; kind: string; parentId: number | null }>();
  const children = new Map<number, number[]>();
  for (const r of await store.query(`SELECT id, name, qualified, kind, parentId FROM Symbol WHERE kind IN ('function','method','class','struct','interface')`)) {
    const id = Number(r.id);
    const parentId = r.parentId == null ? null : Number(r.parentId);
    sym.set(id, { name: String(r.name), qualified: String(r.qualified ?? r.name), kind: String(r.kind), parentId });
    if (parentId !== null) addTo(children, parentId, id);
  }

  // Edges that run their target: calls (incl. `new X()`), and functions/methods passed as values.
  const fromTests: { dst: number; step: Step; test: string }[] = [];
  const out = new Map<number, { dst: number; step: Step }[]>();
  const callers = new Map<number, number>();
  for (const r of await store.query(
    `SELECT e.src, e.dst, e.kind, e.test, e.confidence, s.qualified AS srcName, s.name AS srcBare, s.kind AS srcKind, s.file AS srcFile
     FROM Edge e JOIN Symbol t ON t.id = e.dst LEFT JOIN Symbol s ON s.id = e.src
     WHERE e.kind = 'CALLS' OR (e.kind = 'REFERENCES' AND t.kind IN ('function','method'))`
  )) {
    const src = Number(r.src), dst = Number(r.dst);
    const step: Step = r.confidence === 'fuzzy' ? 'fuzzy' : r.kind === 'REFERENCES' ? 'value' : 'call';
    if (Number(r.test) === 1) {
      // Name the test: its function, or its file when the call sits in an anonymous callback (`it(() => ...)`).
      const named = (r.srcKind === 'function' || r.srcKind === 'method') && r.srcBare;
      fromTests.push({ dst, step, test: named ? String(r.srcName ?? r.srcBare) : String(r.srcFile ?? 'test').split('/').pop()! });
    } else {
      addTo(out, src, { dst, step });
      if (step !== 'fuzzy') callers.set(dst, (callers.get(dst) ?? 0) + 1);
    }
  }

  // Dispatch: interface/base method -> same-named methods of implementing/extending types.
  const subtypes = new Map<number, number[]>();
  for (const r of await store.query(`SELECT src, dst FROM Edge WHERE kind IN ('IMPLEMENTS','EXTENDS') AND confidence = 'resolved'`)) addTo(subtypes, Number(r.dst), Number(r.src));
  const overrides = (m: number): number[] => {
    const s = sym.get(m)!;
    if (s.parentId === null) return [];
    const res: number[] = [];
    for (const t of subtypes.get(s.parentId) ?? []) for (const c of children.get(t) ?? []) if (sym.get(c)?.kind === 'method' && sym.get(c)!.name === s.name) res.push(c);
    return res;
  };

  // Best-first walk: every step weight is <= 1, so the first time a symbol is
  // popped its confidence is the best any path gives it.
  const best = new Map<number, Hit>();
  const done = new Set<number>();
  const heap = new Heap();
  const offer = (id: number, hit: Hit) => {
    if (done.has(id) || !sym.has(id)) return;
    const cur = best.get(id);
    if (cur && (cur.p > hit.p || (cur.p === hit.p && cur.depth <= hit.depth))) return;
    best.set(id, hit);
    heap.insert({ id, p: hit.p });
  };
  for (const e of fromTests) {
    offer(e.dst, { p: e.step === 'fuzzy' ? STEP_WEIGHT.fuzzyFromTest : STEP_WEIGHT[e.step as Exclude<Step, 'dispatch'>], depth: 1, from: null, step: e.step, testName: e.test });
  }
  while (heap.size) {
    const { id, p } = heap.popMax();
    const hit = best.get(id)!;
    if (done.has(id) || hit.p !== p) continue;
    done.add(id);
    const s = sym.get(id)!;
    if (hit.depth < maxDepth) {
      for (const e of out.get(id) ?? []) offer(e.dst, { p: p * STEP_WEIGHT[e.step as Exclude<Step, 'dispatch'>], depth: hit.depth + 1, from: id, step: e.step });
    }
    if (s.kind === 'function' || s.kind === 'method') {
      for (const c of children.get(id) ?? []) if (sym.get(c)!.kind === 'function') offer(c, { p: p * STEP_WEIGHT.nested, depth: hit.depth, from: id, step: 'nested' });
    }
    if (s.kind === 'method') {
      const o = overrides(id);
      for (const c of o) offer(c, { p: p * STEP_WEIGHT.dispatch(o.length), depth: hit.depth, from: id, step: 'dispatch' });
    }
    if (s.kind === 'class' || s.kind === 'struct') {
      for (const c of children.get(id) ?? []) {
        const m = sym.get(c)!;
        if (m.kind === 'method' && (['constructor', '__init__', 'initialize', '__construct'].includes(m.name) || m.name === s.name)) {
          offer(c, { p, depth: hit.depth, from: id, step: 'ctor' });
        }
      }
    }
  }
  const pathOf = (id: number): { path: string[]; steps: Step[] } => {
    const path: string[] = [], steps: Step[] = [];
    for (let cur: number | null = id, guard = 0; cur !== null && guard < 64; guard++) {
      const h: Hit = best.get(cur)!;
      path.unshift(sym.get(cur)!.name);
      steps.unshift(h.step!);
      if (h.from === null) { if (h.testName) path.unshift(h.testName); break; }
      cur = h.from;
    }
    return { path, steps };
  };

  const prefix = opts.pathPrefix?.replace(/^\.?\/+/, '');
  const all: SymbolCoverage[] = [];
  for (const r of await store.query(
    // Interface method signatures have no body to run: not in the population.
    `SELECT s.id, s.name, s.qualified, s.kind, s.file, s.startLine, s.exported FROM Symbol s
     JOIN File f ON f.id = s.fileId AND f.test = 0
     LEFT JOIN Symbol p ON p.id = s.parentId
     WHERE s.kind IN ('function','method') AND COALESCE(p.kind,'') <> 'interface'`
  )) {
    const file = String(r.file);
    if (prefix && !file.startsWith(prefix)) continue;
    const id = Number(r.id);
    const h = best.get(id);
    const hostEntry = !h && !callers.has(id) && r.kind === 'function' && ENTRY_POINT_NAMES.has(String(r.name));
    const reach: Reach = h ? (h.p >= COVERED_AT ? 'covered' : 'uncertain') : hostEntry ? 'entry' : 'none';
    all.push({
      id,
      name: String(r.name),
      qualified: String(r.qualified ?? r.name),
      kind: String(r.kind),
      file,
      line: Number(r.startLine),
      exported: Number(r.exported) === 1,
      reach,
      confidence: h ? Math.round(h.p * 100) / 100 : 0,
      depth: h ? h.depth : null,
      ...(h ? pathOf(id) : { path: [], steps: [] }),
      callers: callers.get(id) ?? 0,
    });
  }

  const count = (xs: SymbolCoverage[]) => {
    const n = (r: Reach) => xs.filter((s) => s.reach === r).length;
    const entry = n('entry');
    const covered = n('covered');
    return {
      total: xs.length, covered, uncertain: n('uncertain'), none: n('none'), entry,
      coveredRatio: ratio(covered, xs.length - entry),
      expected: Math.round(xs.reduce((a, s) => a + (s.reach === 'entry' ? 0 : s.confidence), 0)),
    };
  };
  const byMod = new Map<string, SymbolCoverage[]>();
  for (const s of all) addTo(byMod, moduleKeyOf(s.file), s);
  const modules: ModuleCoverage[] = [...byMod].map(([module, xs]) => {
    const { expected: _e, ...c } = count(xs);
    return { module, ...c };
  });
  modules.sort((a, b) => a.coveredRatio - b.coveredRatio || b.total - a.total || a.module.localeCompare(b.module));

  const rank: Record<Reach, number> = { none: 0, uncertain: 1, covered: 2, entry: 3 };
  let syms = all;
  if (opts.status?.length) syms = syms.filter((s) => opts.status!.includes(s.reach));
  if (opts.exportedOnly) syms = syms.filter((s) => s.exported);
  syms = [...syms].sort(
    (a, b) =>
      rank[a.reach] - rank[b.reach] ||
      a.confidence - b.confidence ||
      Number(b.exported) - Number(a.exported) ||
      b.callers - a.callers ||
      a.file.localeCompare(b.file) ||
      a.line - b.line
  );
  const truncated = syms.length > limit;

  return {
    basis: 'static',
    coveredAt: COVERED_AT,
    maxDepth,
    totals: count(all),
    modules,
    scope: prefix || null,
    symbols: syms.slice(0, limit),
    matched: syms.length,
    truncated,
  };
}

const REACH_HEADING: Record<Reach, string> = {
  none: 'Not reached by any test',
  uncertain: 'Uncertain — a test may run it; not counted as covered',
  covered: 'Covered',
  entry: 'Entry points run by the host, not by code (cover them with integration tests)',
};
const STEP_NOTE: Partial<Record<Step, string>> = {
  value: 'passed as a value',
  nested: 'nested in a reached function',
  dispatch: 'one of several implementations',
  fuzzy: 'called by name only (unverified)',
};

/**
 * Short plain-text report, readable by a person and pasteable into an AI chat
 * as-is. The first line states the basis so it is never mistaken for
 * measured line coverage.
 */
export function renderCoverage(r: CoverageReport, opts: { limit?: number } = {}): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const t = r.totals;
  const counted = t.total - t.entry;
  const lines = [
    `Test coverage — static estimate from the code graph (no test run). Confidence = estimated chance that a test runs the function (directly or through up to ${r.maxDepth - 1} other calls); "covered" needs ${pct(r.coveredAt)} or more, so doubtful cases are never counted as covered. It does not mean every line ran.`,
    `${r.scope ? `Scope: ${r.scope} · ` : ''}${t.total} functions · ${pct(t.coveredRatio)} covered (${t.covered} covered, ${t.uncertain} uncertain, ${t.none} not reached${t.entry ? `; ${t.entry} host entry point${t.entry === 1 ? '' : 's'} not counted` : ''}) · expected really run ≈ ${t.expected} of ${counted}`,
  ];
  const weak = r.modules.filter((m) => m.none + m.uncertain > 0).slice(0, 5);
  if (weak.length > 1 || (weak.length === 1 && weak[0]!.module !== r.scope)) {
    lines.push('', 'Least covered modules:');
    for (const m of weak) lines.push(`  ${m.module}  ${pct(m.coveredRatio)} of ${m.total} (${m.none} not reached, ${m.uncertain} uncertain)`);
  }
  const syms = r.symbols.slice(0, opts.limit ?? r.symbols.length);
  let group: Reach | null = null;
  for (const s of syms) {
    if (s.reach !== group) {
      group = s.reach;
      lines.push('', `${REACH_HEADING[s.reach]} (${t[s.reach]}):`);
    }
    const route = s.path.length > 4 ? [s.path[0], '…', ...s.path.slice(-2)] : s.path;
    const why = [...new Set(s.steps.map((x) => STEP_NOTE[x]).filter(Boolean))];
    const notes = [
      s.reach === 'covered' || s.reach === 'uncertain' ? `confidence ${pct(s.confidence)}` : null,
      s.exported ? 'exported' : null,
      `${s.callers} caller${s.callers === 1 ? '' : 's'}`,
      route.length ? `via ${route.join(' → ')}` : null,
      ...why,
    ].filter(Boolean).join(', ');
    lines.push(`  ${s.file}:${s.line} ${s.name} — ${notes}`);
  }
  if (r.truncated || syms.length < r.symbols.length) lines.push(`  … ${Math.max(0, (r.truncated ? r.matched : r.symbols.length) - syms.length)} more (narrow with a path or --status, or raise --limit)`);
  return lines.join('\n');
}

/**
 * CLI flags for `pairs coverage [path] [--status none,uncertain] [--exported-only]
 * [--depth N] [--limit N]`. Returns an error string on bad input.
 */
export function parseCoverageArgs(args: string[]): CoverageOptions | string {
  const o: CoverageOptions = { limit: 15 };
  const num = (flag: string, v: string | undefined): number | string => {
    const n = Number(v);
    return v !== undefined && Number.isInteger(n) && n >= 0 ? n : `${flag} needs a whole number`;
  };
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i]!.split(/=(.*)/s, 2) as [string, string | undefined];
    const value = (): string | undefined => inline ?? args[++i];
    switch (flag) {
      case '--path': o.pathPrefix = value(); break;
      case '--exported-only': case '--exportedOnly': o.exportedOnly = true; break;
      case '--status': {
        const list = (value() ?? '').split(',').map((x) => x.trim()).filter(Boolean);
        const bad = list.find((x) => !REACHES.includes(x as Reach));
        if (bad || list.length === 0) return `--status takes ${REACHES.join(', ')} (comma-separated)`;
        o.status = list as Reach[];
        break;
      }
      case '--depth': case '--limit': {
        const n = num(flag, value());
        if (typeof n === 'string') return n;
        if (flag === '--depth') o.maxDepth = n; else o.limit = n;
        break;
      }
      default:
        if (flag.startsWith('-')) return `Unknown flag ${flag} for coverage`;
        if (o.pathPrefix !== undefined) return `coverage takes one path (got "${o.pathPrefix}" and "${flag}")`;
        o.pathPrefix = flag;
    }
  }
  return o;
}
