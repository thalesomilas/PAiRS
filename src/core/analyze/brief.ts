/**
 * brief — a compact, once-per-session orientation of the indexed workspace,
 * assembled entirely from data the store/analyses already have (no LLM
 * calls). Answers, in one call: what languages/size is this, what are the
 * subsystems and their hub symbols, where do agents plausibly enter the
 * code, and what's structurally wrong (cycles, drift) — the four questions
 * an agent otherwise burns several find_symbol/module_map/analyze round
 * trips to answer for itself at the start of a task.
 *
 * Deliberately derived, not generated: every field here is a straight
 * aggregation over Symbol/Edge/File and moduleMap's already-computed
 * clusters/cycles/drift — no summarization, no LLM in the loop. Kept under a
 * hard prose budget (renderBrief) so it stays a one-time orientation read,
 * not a report a caller has to page through.
 *
 * Pure core: only the CodeStore contract + moduleMap (R10) — testable
 * without vscode or a CLI process.
 */

import type { CodeStore } from '../../store/graph/codeStore';
import type { CodeLang, SymbolRecord } from '../indexer/types';
import { ENTRY_POINT_NAMES, TEST_PATH_REGEX_SQL } from '../indexer/types';
import { moduleMap } from './moduleMap';
import type { ModuleMap } from './moduleMap';

export interface BriefLanguageStat {
  lang: CodeLang;
  files: number;
  symbols: number;
}

export interface BriefSubsystem {
  /** 1-based index, matching module_map's "subsystem N" numbering. */
  id: number;
  /** Modules (directories) in this subsystem, sorted. */
  modules: string[];
  /** Lowest dependency layer among the subsystem's modules — its rough position in the stack. */
  layer: number;
  /** Main folder: the module with the most files in this subsystem. */
  mainFolder: string;
  /** Highest fan-in symbols declared in this subsystem's modules, 3-5. */
  hubs: Array<{ symbol: SymbolRecord; fanIn: number }>;
}

export interface BriefEntryPoint {
  symbol: SymbolRecord;
  reason: 'entry-point-name' | 'exported-no-callers' | 'cli-router';
}

export interface Brief {
  languages: BriefLanguageStat[];
  totalFiles: number;
  totalSymbols: number;
  fuzzyRate: number;
  subsystems: BriefSubsystem[];
  entryPoints: BriefEntryPoint[];
  cycleCount: number;
  driftRatioPct: number;
  /** module_map's layout-vs-dependency agreement, as a percentage. */
  layoutAgreementPct: number;
  suggestedCommands: string[];
}

/** Hub list length per subsystem — 3-5 per the design brief. */
const HUB_MAX = 5;
const MAX_SUBSYSTEMS = 6;
const MAX_ENTRY_POINTS = 8;

/**
 * Per-symbol incoming reference-edge count (fan-in), for hub ranking.
 * Excludes test-originated edges (Edge.test — the same flag executors.ts's
 * boundary query excludes on): a hub ranking that counts a symbol's own test
 * file calling it isn't measuring how central the symbol is to the rest of
 * the codebase.
 */
async function fanInBySymbol(store: CodeStore, symbolIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (symbolIds.length === 0) return out;
  // Chunk defensively — same rationale as getMany's chunking (SQLite's
  // default parameter-count ceiling), even though a brief's hub candidate
  // set is small in practice.
  const CHUNK = 400;
  for (let i = 0; i < symbolIds.length; i += CHUNK) {
    const chunk = symbolIds.slice(i, i + CHUNK);
    const params: Record<string, unknown> = {};
    chunk.forEach((id, idx) => {
      params[`id${idx}`] = id;
    });
    const rows = await store.query(
      `SELECT e.dst AS id, COUNT(*) AS n FROM Edge e
       WHERE e.dst IN (${chunk.map(() => '?').join(',')})
         AND e.kind IN ('CALLS','READS','WRITES','IMPLEMENTS','EXTENDS','REFERENCES')
         AND COALESCE(e.test, 0) = 0
       GROUP BY e.dst`,
      params
    );
    for (const r of rows) out.set(Number(r.id), Number(r.n));
  }
  return out;
}

/** Symbols with zero *any-kind* incoming reference edge — candidate entry points/hubs share this query shape. */
async function fanInZero(store: CodeStore): Promise<Set<number>> {
  const rows = await store.query(
    `SELECT s.id AS id FROM Symbol s
     WHERE s.kind <> 'module'
       AND NOT EXISTS (SELECT 1 FROM Edge e WHERE e.dst = s.id AND e.kind IN ('CALLS','READS','WRITES','IMPLEMENTS','EXTENDS','REFERENCES'))`
  );
  return new Set(rows.map((r) => Number(r.id)));
}

async function languageStats(store: CodeStore): Promise<BriefLanguageStat[]> {
  const rows = await store.query(
    `SELECT f.lang AS lang, COUNT(DISTINCT f.id) AS files, COUNT(s.id) AS symbols
     FROM File f LEFT JOIN Symbol s ON s.fileId = f.id AND s.kind <> 'module'
     GROUP BY f.lang ORDER BY symbols DESC, files DESC`
  );
  return rows
    .filter((r) => r.lang !== null)
    .map((r) => ({ lang: String(r.lang) as CodeLang, files: Number(r.files), symbols: Number(r.symbols) }));
}

async function buildSubsystems(store: CodeStore, map: ModuleMap): Promise<BriefSubsystem[]> {
  const metricOf = new Map(map.metrics.map((m) => [m.module, m]));
  // Largest subsystems (by module count) first — the ones an agent is most
  // likely to actually touch; a 1-module "subsystem" carries little signal.
  const ranked = [...map.clusters].sort((a, b) => b.modules.length - a.modules.length);
  const top = ranked.slice(0, MAX_SUBSYSTEMS);

  const out: BriefSubsystem[] = [];
  for (const c of top) {
    const modules = [...c.modules].sort();
    const layer = Math.min(...modules.map((m) => metricOf.get(m)?.layer ?? 0));
    const mainFolder =
      [...modules].sort((a, b) => (metricOf.get(b)?.files ?? 0) - (metricOf.get(a)?.files ?? 0) || a.localeCompare(b))[0] ??
      modules[0]!;

    // Hub candidates: symbols declared under this subsystem's modules,
    // restricted to kinds that read as a public API surface (class/
    // struct/interface/enum/trait/function/method — not field/var/param/
    // const/static/macro, which are rarely what an agent orienting on a
    // subsystem wants pointed at first). Also excludes:
    //  - symbols in test files (isTestPath's regex, reused via the
    //    regexp_matches SQL function rules already register — a test's
    //    helper functions aren't the subsystem's public hubs);
    //  - symbols nested inside a function/method body (parentId's parent
    //    has kind function/method) — a local closure or an object literal's
    //    method (e.g. `indexAdd.push`) isn't a top-level or class-member API
    //    even though the extractor gives it a qualified name that looks
    //    like one.
    // Restricting to files under these module prefixes keeps the query
    // cheap without a new index.
    const likeClauses = modules.map(() => `f.path LIKE ? ESCAPE '\\'`).join(' OR ');
    const likeParams: Record<string, unknown> = {};
    modules.forEach((m, idx) => {
      likeParams[`m${idx}`] = `${m.replace(/[\\%_]/g, (ch) => `\\${ch}`)}/%`;
    });
    const HUB_KINDS = "'class','struct','interface','enum','trait','function','method'";
    const rows =
      modules.length === 0
        ? []
        : await store.query(
            `SELECT s.id AS id, s.name AS name, s.qualified AS qualified, s.kind AS kind, s.lang AS lang,
                    s.startLine AS startLine, s.endLine AS endLine, s.signature AS signature, s.doc AS doc,
                    s.file AS file, s.exported AS exported
             FROM Symbol s
             JOIN File f ON f.id = s.fileId
             LEFT JOIN Symbol p ON p.id = s.parentId
             WHERE s.kind IN (${HUB_KINDS})
               AND (${likeClauses})
               AND NOT regexp_matches(f.path, ?)
               AND (p.id IS NULL OR p.kind NOT IN ('function','method'))`,
            { ...likeParams, testPathRe: TEST_PATH_REGEX_SQL }
          );
    const candidates = rows as unknown as Array<SymbolRecord & { id: number }>;
    const fanIn = await fanInBySymbol(
      store,
      candidates.map((s) => s.id)
    );
    const hubs = candidates
      .map((s) => ({ symbol: s as SymbolRecord, fanIn: fanIn.get(s.id) ?? 0 }))
      .filter((h) => h.fanIn > 0)
      .sort((a, b) => b.fanIn - a.fanIn || a.symbol.qualified.localeCompare(b.symbol.qualified))
      .slice(0, HUB_MAX);

    out.push({ id: 0, modules, layer, mainFolder, hubs });
  }
  // Renumber to match module_map's 1-based "subsystem N" convention over the
  // *full* cluster list (not just the top slice), so IDs stay stable
  // references an agent can cross-check against a module_map call.
  const idOf = new Map(map.clusters.map((c, i) => [c.id, i + 1]));
  return out.map((s, i) => ({ ...s, id: idOf.get(top[i]!.id) ?? i + 1 }));
}

/**
 * Likely entry points: workspace-recognized entry-point names (main/
 * activate/deactivate — ENTRY_POINT_NAMES), plus exported symbols with zero
 * in-workspace callers (a signal, not a verdict — same caveat analyze
 * dead_code carries), deduplicated and capped.
 */
async function findEntryPoints(store: CodeStore): Promise<BriefEntryPoint[]> {
  const zeroFanIn = await fanInZero(store);
  const seen = new Set<number>();
  const out: BriefEntryPoint[] = [];

  // Pass 1: exact ENTRY_POINT_NAMES matches (main/activate/deactivate).
  for (const name of ENTRY_POINT_NAMES) {
    const hit = await store.lookup(name);
    const syms = Array.isArray(hit) ? hit : hit.candidates;
    for (const s of syms) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push({ symbol: s, reason: 'entry-point-name' });
    }
  }

  // Pass 2: exported, zero-fan-in symbols of kinds that plausibly mark an
  // entry surface (function/class — not every unreferenced field/const,
  // which is dead-code territory rather than an entry point).
  if (out.length < MAX_ENTRY_POINTS) {
    const rows = await store.query(
      `SELECT s.id AS id, s.name AS name, s.qualified AS qualified, s.kind AS kind, s.lang AS lang,
              s.startLine AS startLine, s.endLine AS endLine, s.signature AS signature, s.doc AS doc, s.file AS file
       FROM Symbol s
       WHERE s.kind IN ('function','method') AND s.exported = 1
       ORDER BY s.file, s.startLine`
    );
    for (const r of rows as unknown as Array<SymbolRecord & { id: number }>) {
      if (out.length >= MAX_ENTRY_POINTS) break;
      if (seen.has(r.id) || !zeroFanIn.has(r.id)) continue;
      seen.add(r.id);
      out.push({ symbol: r as SymbolRecord, reason: 'exported-no-callers' });
    }
  }

  // src/ entry points first, scripts/ last: a `main`/`activate` under src/
  // is the workspace's real entry surface; the same names under scripts/
  // are usually one-off build/sync tooling — worth knowing about, but not
  // where an agent orienting on the codebase should look first. Stable
  // sort (Array.prototype.sort is stable) keeps each pass's internal order
  // (ENTRY_POINT_NAMES hits first, then exported-no-callers) within a tier.
  out.sort((a, b) => folderRank(a.symbol.file) - folderRank(b.symbol.file));

  return out.slice(0, MAX_ENTRY_POINTS);
}

/** src/ first, everything else in the middle, scripts/ last — see findEntryPoints. */
function folderRank(file: string): number {
  if (file === 'scripts' || file.startsWith('scripts/')) return 2;
  if (file === 'src' || file.startsWith('src/')) return 0;
  return 1;
}

export async function buildBrief(store: CodeStore): Promise<Brief> {
  const [stats, map, languages, entryPoints] = await Promise.all([
    store.stats(),
    moduleMap(store),
    languageStats(store),
    findEntryPoints(store),
  ]);
  const subsystems = await buildSubsystems(store, map);

  const suggestedCommands = suggestCommands(map, entryPoints);

  return {
    languages,
    totalFiles: stats.files,
    totalSymbols: stats.symbols,
    fuzzyRate: stats.fuzzyRate,
    subsystems,
    entryPoints,
    cycleCount: map.cycles.length,
    driftRatioPct: Math.round(map.driftRatio * 100),
    layoutAgreementPct: Math.round(map.layoutDrift * 100),
    suggestedCommands,
  };
}

function suggestCommands(map: ModuleMap, entryPoints: BriefEntryPoint[]): string[] {
  const out: string[] = [];
  if (map.cycles.length > 0) {
    const c = map.cycles[0]!;
    out.push(`pairs module_map --boundary "${c[0]} -> ${c[1] ?? c[0]}"  # inspect the first module cycle`);
  }
  const seedEntry = entryPoints[0];
  if (seedEntry) {
    // A bare name (e.g. "main") is frequently declared in several files —
    // context_pack would report all of them. Disambiguate with the file:
    // --path targets the entry point's own file, which for an entry-point
    // symbol (main/activate/an unreferenced exported function) reliably
    // means "this declaration", the same one the brief just pointed at.
    out.push(`pairs context_pack --path "${seedEntry.symbol.file}"  # orient around a likely entry point`);
  }
  if (map.drift.length > 0) {
    const d = map.drift[0]!;
    out.push(`pairs module_map --boundary "${d.from} -> ${d.to}"  # inspect the heaviest cross-subsystem edge`);
  }
  if (out.length < 3) out.push('pairs analyze dead_code --includeExported  # find unreferenced exports');
  if (out.length < 3) out.push('pairs module_map  # full subsystem/cycle/drift view');
  return out.slice(0, 3);
}

const CHAR_BUDGET = 6000;

function truncateToBudget(s: string, budget: number): string {
  if (s.length <= budget) return s;
  const cut = s.slice(0, budget - 20);
  const lastNl = cut.lastIndexOf('\n');
  return `${cut.slice(0, lastNl > 0 ? lastNl : cut.length)}\n… (brief truncated at ${budget} chars — call module_map/analyze for the rest)`;
}

/** Renders a Brief to prose, hard-capped at CHAR_BUDGET characters. */
export function renderBrief(b: Brief): string {
  const lines: string[] = [];
  lines.push(`PAiRS brief — ${b.totalFiles} files, ${b.totalSymbols} symbols, fuzzyRate ${(b.fuzzyRate * 100).toFixed(0)}%.`);
  lines.push(
    b.languages.length
      ? `Languages: ${b.languages.map((l) => `${l.lang} (${l.files} files, ${l.symbols} sym)`).join(', ')}.`
      : 'Languages: none indexed.'
  );

  lines.push('');
  lines.push(`Subsystems (${b.subsystems.length} of ${b.subsystems.length}, largest first; layer 0 = depends on nothing):`);
  if (b.subsystems.length === 0) {
    lines.push('  (none detected — single module or no cross-module dependencies indexed)');
  } else {
    for (const s of b.subsystems) {
      lines.push(`  ${s.mainFolder} (L${s.layer}, ${s.modules.length} module(s)): ${s.modules.join(', ')}`);
      if (s.hubs.length === 0) {
        lines.push('    hubs: (none with in-workspace callers)');
      } else {
        lines.push(
          '    hubs: ' + s.hubs.map((h) => `${h.symbol.qualified || h.symbol.name} [${h.symbol.kind}] ←${h.fanIn}  ${h.symbol.file}:${h.symbol.startLine}`).join('; ')
        );
      }
    }
  }

  lines.push('');
  lines.push(`Likely entry points (${b.entryPoints.length}):`);
  if (b.entryPoints.length === 0) {
    lines.push('  (none found — no ENTRY_POINT_NAMES match and no exported, zero-caller function/method)');
  } else {
    for (const e of b.entryPoints) {
      lines.push(`  - ${e.symbol.qualified || e.symbol.name} [${e.reason}]  ${e.symbol.file}:${e.symbol.startLine}`);
    }
  }

  lines.push('');
  lines.push(`Cycles: ${b.cycleCount}. Drift: ${b.driftRatioPct}% of dependency weight crosses subsystem boundaries (layout agreement ${b.layoutAgreementPct}%).`);

  lines.push('');
  lines.push('Suggested next commands:');
  for (const cmd of b.suggestedCommands) lines.push(`  ${cmd}`);

  return truncateToBudget(lines.join('\n'), CHAR_BUDGET);
}

export { CHAR_BUDGET as BRIEF_CHAR_BUDGET };
