/**
 * Atlas: one row per module combining structure (moduleMap), test coverage,
 * git churn and (optionally) anti-pattern counts into a risk-ranked project
 * map. Pure core: churn and anti-patterns are injected, nothing here touches
 * git or an editor.
 */

import type { CodeStore } from '../../store/graph/codeStore';
import { antiPatterns, ANTI_PATTERN_LABEL } from './antiPatterns';
import { isNonModuleFile, moduleKeyOf, moduleMap, type ModuleMapOptions } from './moduleMap';

/** Per-file churn, structurally identical to platform/gitChurn's FileChurn. */
export interface AtlasFileChurn {
  commits: number;
  added: number;
  deleted: number;
  lastChanged: number;
}

export type AtlasChurnFn = () => Promise<ReadonlyMap<string, AtlasFileChurn>>;

export interface AtlasAntiPatterns {
  count: number;
  top: string[];
}

/** Plug-in point for anti-pattern counts (module keys in, module -> summary out). */
export type AntiPatternsByModule = (modules: string[]) => Promise<Map<string, AtlasAntiPatterns>>;

/** Anti-pattern counts per module, from one antiPatterns pass. */
export function antiPatternsPerModule(store: CodeStore, mm: ModuleMapOptions = {}): AntiPatternsByModule {
  return async () => {
    const res = await antiPatterns(store, { limit: Number.MAX_SAFE_INTEGER });
    const out = new Map<string, AtlasAntiPatterns>();
    for (const f of res.findings) {
      const key = moduleKeyOf(f.symbol.file, mm);
      const row = out.get(key) ?? { count: 0, top: [] };
      row.count++;
      if (row.top.length < 3) row.top.push(`${ANTI_PATTERN_LABEL[f.kind]} ${f.symbol.name}`);
      out.set(key, row);
    }
    return out;
  };
}

export interface AtlasOptions extends ModuleMapOptions {
  churn?: AtlasChurnFn;
  antiPatternsByModule?: AntiPatternsByModule;
  /** Max module rows returned (after risk sort). Default 30. */
  limit?: number;
}

export interface AtlasHotspot {
  file: string;
  commits: number;
  lines: number;
  fanIn: number;
  score: number;
}

export interface AtlasRow {
  module: string;
  layer: number;
  files: number;
  symbols: number;
  fanIn: number;
  fanOut: number;
  inCycle: boolean;
  /** Exported (non-module) symbols. */
  publicSurface: number;
  /** Distinct names bound from outside the workspace (imports of packages/stdlib). */
  externalDeps: { count: number; top: string[] };
  /** Share (0..1) of exported functions/methods with a direct test caller; null when there are none. */
  testRatio: number | null;
  churn: { commits: number; lines: number } | null;
  hotspots: AtlasHotspot[];
  antiPatterns: AtlasAntiPatterns | null;
  /** 0-100. */
  risk: number;
  why: string;
}

export interface Atlas {
  rows: AtlasRow[];
  /** Total modules before `limit` was applied. */
  totalModules: number;
  cycles: string[][];
  /**
   * Layer violations: the minimal-ish edge set whose removal makes the module
   * graph acyclic (moduleMap's cycleCuts) — the dependencies pointing "up".
   */
  layerViolations: Array<{ from: string; to: string; weight: number }>;
  totals: { modules: number; files: number; symbols: number; commits: number; lines: number; hasChurn: boolean };
}

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);

export async function atlas(store: CodeStore, opts: AtlasOptions = {}): Promise<Atlas> {
  const mmOpts: ModuleMapOptions = { depth: opts.depth, resolution: opts.resolution };
  const mm = await moduleMap(store, mmOpts);
  const keyOf = (file: string) => moduleKeyOf(file, mmOpts);
  const inCycle = new Set(mm.cycles.flat());

  // Public surface per file.
  const surface = new Map<string, number>();
  for (const r of await store.query(
    `SELECT file, COUNT(*) AS n FROM Symbol WHERE exported = 1 AND kind <> 'module' GROUP BY file`
  )) {
    surface.set(String(r.file), Number(r.n));
  }

  // Exported callables (denominator) vs those with no test caller (numerator complement).
  const callables = new Map<string, number>();
  for (const r of await store.query(
    `SELECT file, COUNT(*) AS n FROM Symbol WHERE exported = 1 AND kind IN ('function','method') GROUP BY file`
  )) {
    callables.set(String(r.file), Number(r.n));
  }
  const untestedBy = new Map<string, number>();
  for (const s of await store.untested({})) {
    if (s.kind !== 'function' && s.kind !== 'method') continue;
    untestedBy.set(s.file, (untestedBy.get(s.file) ?? 0) + 1);
  }

  // File-level fan-in (distinct importing files), for hotspot weighting.
  const fileFanIn = new Map<string, number>();
  for (const r of await store.query(
    `SELECT b.file AS file, COUNT(DISTINCT a.file) AS n
     FROM Edge e JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
     WHERE e.kind = 'DEPENDS_ON' AND a.file <> b.file AND COALESCE(e.test, 0) = 0
     GROUP BY b.file`
  )) {
    fileFanIn.set(String(r.file), Number(r.n));
  }

  // Names bound from outside the workspace, per module.
  const ext = new Map<string, Map<string, number>>();
  for (const r of await store.query(
    `SELECT f.path AS file, x.name AS name FROM ExternalName x JOIN File f ON f.id = x.fileId`
  )) {
    const file = String(r.file);
    if (isNonModuleFile(file)) continue;
    const m = keyOf(file);
    let names = ext.get(m);
    if (!names) ext.set(m, (names = new Map()));
    names.set(String(r.name), (names.get(String(r.name)) ?? 0) + 1);
  }

  const churn = opts.churn ? await opts.churn() : null;
  const moduleChurn = new Map<string, { commits: number; lines: number }>();
  const moduleFiles = new Map<string, AtlasHotspot[]>();
  if (churn) {
    for (const [file, c] of churn) {
      if (isNonModuleFile(file)) continue;
      const m = keyOf(file);
      const lines = c.added + c.deleted;
      const mc = moduleChurn.get(m) ?? { commits: 0, lines: 0 };
      mc.commits += c.commits;
      mc.lines += lines;
      moduleChurn.set(m, mc);
      if (!fileFanIn.has(file) && !surface.has(file)) continue; // not an indexed source file
      const fanIn = fileFanIn.get(file) ?? 0;
      const list = moduleFiles.get(m) ?? [];
      list.push({ file, commits: c.commits, lines, fanIn, score: c.commits * (1 + fanIn) });
      moduleFiles.set(m, list);
    }
  }

  const apMap = opts.antiPatternsByModule ? await opts.antiPatternsByModule(mm.modules) : null;

  // Per-module aggregates of per-file facts.
  const pub = new Map<string, number>();
  const tot = new Map<string, number>();
  const unt = new Map<string, number>();
  for (const [f, n] of surface) if (!isNonModuleFile(f)) pub.set(keyOf(f), (pub.get(keyOf(f)) ?? 0) + n);
  for (const [f, n] of callables) if (!isNonModuleFile(f)) tot.set(keyOf(f), (tot.get(keyOf(f)) ?? 0) + n);
  for (const [f, n] of untestedBy) if (!isNonModuleFile(f)) unt.set(keyOf(f), (unt.get(keyOf(f)) ?? 0) + n);

  const maxLines = Math.max(1, ...[...moduleChurn.values()].map((c) => c.lines));
  const maxFanIn = Math.max(1, ...mm.metrics.map((m) => m.fanIn));
  const maxAp = Math.max(1, ...[...(apMap?.values() ?? [])].map((a) => a.count));

  const rows: AtlasRow[] = mm.metrics.map((m) => {
    const t = tot.get(m.module) ?? 0;
    const testRatio = t > 0 ? clamp01(1 - (unt.get(m.module) ?? 0) / t) : null;
    const mc = churn ? (moduleChurn.get(m.module) ?? { commits: 0, lines: 0 }) : null;
    const ap = apMap?.get(m.module) ?? null;
    const names = ext.get(m.module);
    const hot = (moduleFiles.get(m.module) ?? []).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, 3);

    // Risk: weighted blend of normalized components; weights of unavailable
    // components are dropped so a missing signal doesn't deflate the score.
    const comps: Array<{ w: number; v: number; label: string }> = [];
    if (mc) comps.push({ w: 30, v: clamp01(mc.lines / maxLines), label: 'high churn' });
    if (testRatio !== null) comps.push({ w: 25, v: 1 - testRatio, label: `${Math.round(testRatio * 100)}% tested` });
    comps.push({ w: 15, v: inCycle.has(m.module) ? 1 : 0, label: 'in cycle' });
    comps.push({ w: 15, v: clamp01(m.fanIn / maxFanIn), label: `fan-in ${m.fanIn}` });
    if (ap) comps.push({ w: 15, v: clamp01(ap.count / maxAp), label: `${ap.count} anti-pattern${ap.count === 1 ? '' : 's'}` });
    const wsum = comps.reduce((s, c) => s + c.w, 0);
    const risk = Math.round((100 * comps.reduce((s, c) => s + c.w * c.v, 0)) / wsum);
    const why = comps
      .filter((c) => c.v >= 0.4)
      .sort((a, b) => b.w * b.v - a.w * a.v)
      .slice(0, 3)
      .map((c) => c.label)
      .join(', ');

    return {
      module: m.module,
      layer: m.layer,
      files: m.files,
      symbols: m.symbols,
      fanIn: m.fanIn,
      fanOut: m.fanOut,
      inCycle: inCycle.has(m.module),
      publicSurface: pub.get(m.module) ?? 0,
      externalDeps: {
        count: names?.size ?? 0,
        top: [...(names ?? [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([n]) => n),
      },
      testRatio,
      churn: mc,
      hotspots: hot,
      antiPatterns: ap,
      risk,
      why,
    };
  }).filter((r) => r.files > 0 || r.symbols > 0);

  rows.sort((a, b) => b.risk - a.risk || a.module.localeCompare(b.module));
  const totals = {
    modules: rows.length,
    files: rows.reduce((s, r) => s + r.files, 0),
    symbols: rows.reduce((s, r) => s + r.symbols, 0),
    commits: rows.reduce((s, r) => s + (r.churn?.commits ?? 0), 0),
    lines: rows.reduce((s, r) => s + (r.churn?.lines ?? 0), 0),
    hasChurn: churn !== null,
  };
  return {
    rows: rows.slice(0, opts.limit ?? 30),
    totalModules: rows.length,
    cycles: mm.cycles,
    layerViolations: mm.cycleCuts,
    totals,
  };
}

/** Compact prose: totals, top risky modules one line each, cycles. */
export function renderAtlas(a: Atlas, limit = 10): string {
  const t = a.totals;
  const out: string[] = [];
  out.push(
    `Atlas: ${t.modules} modules, ${t.files} files, ${t.symbols} symbols` +
      (t.hasChurn ? `, ${t.commits} file-commits / ${t.lines} lines churned` : '') +
      `, ${a.cycles.length} cycle${a.cycles.length === 1 ? '' : 's'}.`
  );
  const rows = a.rows.slice(0, limit);
  if (rows.length) out.push('Riskiest modules:');
  for (const r of rows) {
    const bits = [`L${r.layer}`, `${r.files}f/${r.symbols}s`, `in ${r.fanIn}/out ${r.fanOut}`];
    if (r.testRatio !== null) bits.push(`${Math.round(r.testRatio * 100)}% tested`);
    if (r.churn) bits.push(`${r.churn.commits}c/${r.churn.lines}l`);
    if (r.antiPatterns) bits.push(`${r.antiPatterns.count} AP`);
    let line = `- ${r.module} [risk ${r.risk}] ${bits.join(', ')}`;
    if (r.why) line += ` — ${r.why}`;
    if (r.hotspots[0]) line += `; hot: ${r.hotspots[0].file}`;
    out.push(line);
  }
  if (a.totalModules > rows.length) out.push(`... ${a.totalModules - rows.length} more modules`);
  for (const c of a.cycles.slice(0, 5)) out.push(`Cycle: ${c.join(' <-> ')}`);
  if (a.cycles.length > 5) out.push(`... ${a.cycles.length - 5} more cycles`);
  if (a.layerViolations.length) {
    out.push(`Layer violations (cut to break cycles): ${a.layerViolations.slice(0, 5).map((v) => `${v.from} -> ${v.to}`).join(', ')}`);
  }
  return out.join('\n');
}
