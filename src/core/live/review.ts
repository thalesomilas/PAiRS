/**
 * The "what should I look at" view over one or several sources (the workspace
 * folders and other git worktrees): ranked items to list, and the ones that
 * play by themselves.
 */

import type { Scene, SceneLink, SceneNode, Since } from './capture';
import { digest, patternPhrase, type Item, type Level } from './rank';
import { layout, MAX_BOXES, playItem, playScene, type PlayScene } from './stage';

export interface ReviewSource {
  id: string;
  label: string;
  net: Scene | null;
}

export interface ReviewItem {
  id: string;
  level: Level;
  title: string;
  reason: string;
  inTest: boolean;
  /** Node key of the symbol the item is about, to jump to. */
  focus: string;
  /** File the item is about, to group the list by. */
  file: string;
  /** Index into the sources, for label and colour. */
  source: number;
}

export interface ModuleRow {
  module: string;
  attention: number;
  structure: number;
  detail: number;
}

export interface ReviewView {
  /** The folder or module looked at; empty for everything. */
  scope: string;
  /** Folders and modules that have changes, to choose a scope from. */
  scopes: string[];
  /** Where the changes are, for a view too long to read; empty otherwise. */
  overview: ModuleRow[];
  /** Items outside the scope. */
  outside: { total: number; attention: number };
  since: Since;
  sources: string[];
  items: ReviewItem[];
  counts: Record<Level, number>;
  /** Files with changes (listed or not), for the session header. */
  files: number;
  /** Details that are in test files. */
  tests: number;
  writing: string[];
  /** Items counted but not listed. */
  unlisted: number;
  /** Items that need attention, ready to play; the whole-session picture last when there is one. */
  plays: PlayScene[];
  /** Id of the whole-session picture in `plays`, when there are enough changes to need one. */
  overall?: string;
}

export interface Review {
  view: ReviewView;
  /** Where an item comes from, and its picture. */
  find(id: string): { source: string; net: Scene; item: Item; scene?: Scene } | undefined;
  play(id: string): PlayScene | undefined;
}

export const MAX_LISTED = 200;
const MAX_PLAYS = 30;
/** From this many items on, say where they are. */
export const OVERVIEW_FROM = 20;
export const MAX_ROWS = 30;

export const inScope = (module: string, scope: string): boolean => !scope || module === scope || module.startsWith(`${scope}/`);

/** Every module with changes and each folder above it. */
function foldersOf(modules: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const m of modules) {
    const parts = m.split('/');
    parts.forEach((_, i) => out.add(parts.slice(0, i + 1).join('/')));
  }
  return [...out].sort();
}

function overviewOf(items: readonly Item[], scope: string): ModuleRow[] {
  if (items.length < OVERVIEW_FROM) return [];
  const rows = new Map<string, ModuleRow>();
  for (const item of items) {
    const module = item.modules.find((m) => inScope(m, scope))!;
    const row = rows.get(module) ?? { module, attention: 0, structure: 0, detail: 0 };
    row[item.level]++;
    rows.set(module, row);
  }
  if (rows.size < 2) return [];
  return [...rows.values()].sort((a, b) => b.attention - a.attention || b.structure - a.structure || b.detail - a.detail || a.module.localeCompare(b.module)).slice(0, MAX_ROWS);
}

const OVERALL = 'overall';
/** The changes the whole picture names. */
const MAX_POINTS = 4;
/** Changes from this many items on get a whole-session picture. */
export const OVERALL_FROM = 2;

/**
 * Every change of one source in one picture: the most important changed
 * symbols (in ranked order, at most {@link MAX_BOXES}) and the links between them.
 */
export function overallScene(net: Scene, items: readonly Item[]): { scene: Scene; total: number } {
  const byKey = new Map<string, SceneNode>(net.nodes.map((n) => [n.key, n]));
  const changed = [...new Set(items.map((i) => i.focus))].filter((k) => byKey.has(k));
  const keys = new Set(changed.slice(0, MAX_BOXES));
  const links: SceneLink[] = net.links.filter((l) => keys.has(l.from) && keys.has(l.to));
  const nodes = [...keys].map((k) => byKey.get(k)!);
  const files = new Set(nodes.map((n) => n.file));
  return {
    scene: {
      v: 1,
      id: `${net.id}:${OVERALL}`,
      at: net.at,
      files: net.files.filter((f) => files.has(f.path)),
      nodes,
      links,
      affected: net.affected.filter((a) => keys.has(a.key)),
      writing: [],
      omitted: 0,
      ...(net.source ? { source: net.source } : {}),
    },
    total: changed.length,
  };
}

function overallPlay(id: string, net: Scene, items: readonly Item[], since: Since): PlayScene {
  const { scene, total } = overallScene(net, items);
  const play = playScene(scene);
  const keys = scene.nodes.map((n) => n.key);
  const count = (s: string): number => scene.nodes.filter((n) => n.state === s).length;
  const parts = [['added', count('added')], ['changed', count('changed') + count('renamed')], ['removed', count('removed')]]
    .filter(([, n]) => n)
    .map(([w, n]) => `${n} ${w}`);
  const attention = items.filter((i) => i.level === 'attention').length;
  const more = total > keys.length ? ` The ${keys.length} most important of ${total} are drawn.` : '';
  const shifted = scene.nodes.filter((n) => n.patterns);
  const patterns = shifted.length ? ` Design patterns likely shifted: ${shifted.slice(0, 3).map((n) => `${n.name} (${patternPhrase(n)})`).join('; ')}.` : '';
  const text = `${total} changed symbol${total === 1 ? '' : 's'} in ${net.files.length} file${net.files.length === 1 ? '' : 's'} ${since === 'session' ? 'this session' : 'since you last looked'}${parts.length ? ` (${parts.join(', ')})` : ''}${attention ? `, ${attention} needing attention` : ''}.${more}${patterns}`;
  play.id = id;
  play.headline = 'Whole picture';
  const points = items.slice(0, MAX_POINTS).map((i) => `${i.title}: ${i.reason}`);
  play.beats = [{ tone: attention ? 'warn' : 'info', title: 'Whole picture', text, points, focus: keys, links: scene.links.map((_, i) => i), stage: layout(scene, keys) }];
  return play;
}

export function buildReview(sources: readonly ReviewSource[], since: Since, scope = ''): Review {
  const every = sources.flatMap((s, index) => (s.net ? digest(s.net).map((item) => ({ id: `${s.id}\n${item.id}`, index, source: s, net: s.net!, item })) : []));
  const all = every.filter((e) => e.item.modules.some((m) => inScope(m, scope)));
  const outside = every.filter((e) => !all.includes(e));
  const order: Level[] = ['attention', 'structure', 'detail'];
  all.sort((a, b) => order.indexOf(a.item.level) - order.indexOf(b.item.level));
  const counts: Record<Level, number> = { attention: 0, structure: 0, detail: 0 };
  const listed: Record<Level, number> = { attention: 0, structure: 0, detail: 0 };
  const items: ReviewItem[] = [];
  for (const e of all) {
    const { level, title, reason, inTest } = e.item;
    counts[level]++;
    if (listed[level] >= MAX_LISTED) continue;
    listed[level]++;
    const file = e.net.nodes.find((n) => n.key === e.item.focus)?.file ?? e.net.files[0]?.path ?? '';
    items.push({ id: e.id, level, title, reason, inTest, file, focus: e.item.focus, source: e.index });
  }
  const byId = new Map(every.map((e) => [e.id, e]));
  // The source with the most changes in scope gets the whole-session picture.
  const perSource = sources.map((s, index) => ({ s, items: all.filter((e) => e.index === index).map((e) => e.item) }));
  const main = perSource.sort((a, b) => b.items.length - a.items.length)[0];
  const overallId = main && main.s.net && main.items.length >= OVERALL_FROM ? `${main.s.id}\n${OVERALL}` : undefined;
  const overall = overallId ? overallPlay(overallId, main!.s.net!, main!.items, since) : undefined;
  if (overall && sources.length > 1) overall.headline = `${main!.s.label} · ${overall.headline}`;
  const play = (id: string): PlayScene | undefined => {
    if (overall && id === overallId) return overall;
    const e = byId.get(id);
    if (!e) return undefined;
    const p = playItem(e.net, e.item);
    p.id = id;
    if (sources.length > 1) p.headline = `${e.source.label} · ${p.headline}`;
    return p;
  };
  return {
    view: {
      since,
      scope,
      scopes: foldersOf(every.flatMap((e) => e.item.modules)),
      overview: overviewOf(all.map((e) => e.item), scope),
      outside: { total: outside.length, attention: outside.filter((e) => e.item.level === 'attention').length },
      sources: sources.map((s) => s.label),
      items,
      counts,
      files: sources.reduce((n, s) => n + (s.net?.files.length ?? 0), 0),
      tests: all.filter((e) => e.item.level === 'detail' && e.item.inTest).length,
      writing: sources.flatMap((s) => s.net?.writing ?? []),
      unlisted: all.length - items.length + sources.reduce((n, s) => n + (s.net?.omitted ?? 0), 0),
      plays: [...items.filter((i) => i.level === 'attention').slice(0, MAX_PLAYS).map((i) => play(i.id)!), ...(overall ? [overall] : [])],
      ...(overallId ? { overall: overallId } : {}),
    },
    find: (id) => {
      if (overallId && id === overallId) {
        const net = main!.s.net!;
        return { source: main!.s.id, net, item: main!.items[0]!, scene: overallScene(net, main!.items).scene };
      }
      const e = byId.get(id);
      return e && { source: e.source.id, net: e.net, item: e.item };
    },
    play,
  };
}
