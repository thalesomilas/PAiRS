/**
 * Sorts a net {@link Scene} by consequences, so a developer is not shown
 * everything at once: what may now be broken, what changed the shape of the
 * code, and the rest. Every item says why it is where it is, and nothing is
 * dropped. Fixed rules, no model; edits.ts tells a flipped condition from a
 * renamed local.
 */

import { moduleKeyOf } from '../analyze/moduleMap';
import { isTestPath } from '../indexer/types';
import type { Scene, SceneLink, SceneNode } from './capture';
import { displayName, list, previousDisplay, relationLabel } from './narrate';

export type Level = 'attention' | 'structure' | 'detail';

export interface Item {
  /** Stable while the item stands for the same thing. */
  id: string;
  level: Level;
  title: string;
  reason: string;
  /** The node the item is about. */
  focus: string;
  /** Node keys that must be in its picture, most important first. */
  keys: string[];
  inTest: boolean;
  /** Modules it concerns, the one it is listed under first. */
  modules: string[];
}

export const MAX_PICTURE = 7;

const TYPE_KINDS = new Set(['class', 'struct', 'interface', 'trait', 'enum']);
const CALLABLE = new Set(['function', 'fn', 'method']);
/** Languages whose extractor does not say what is exported: there a leading underscore is the convention. */
const NO_EXPORT_INFO = /\.(py|c|h|cc|cpp|cxx|hpp|hh|dart|gd)$/i;

const word = (kind: string): string => (kind === 'fn' ? 'function' : kind === 'var' ? 'variable' : kind === 'const' ? 'constant' : kind);
const parentOf = (qualified: string): string => qualified.replace(/(\.|::)[^.:]+$/, '');
const isIsa = (l: SceneLink): boolean => l.kind === 'EXTENDS' || l.kind === 'IMPLEMENTS';

function isPublic(n: SceneNode): boolean {
  if (n.exported) return true;
  return NO_EXPORT_INFO.test(n.file) && !n.name.startsWith('_') && parentOf(n.qualified) === n.qualified;
}

/** A fact as a reason: "It now returns 1." reads "now returns 1". */
const briefly = (fact: string): string => fact.replace(/^It /, '').replace(/^[A-Z]/, (c) => c.toLowerCase()).replace(/\.$/, '');

function callersPhrase(count: number): string {
  return count === 1 ? '1 unchanged caller' : `${count} unchanged callers`;
}

/** "likely now a Strategy, no longer a Singleton": a hint, never a verdict. */
export function patternPhrase(n: SceneNode): string {
  if (!n.patterns) return '';
  const parts = [...n.patterns.gained.map((p) => `likely now a ${p}`), ...n.patterns.lost.map((p) => `no longer looks like a ${p}`)];
  return parts.join(', ');
}

export function digest(scene: Scene): Item[] {
  const byKey = new Map(scene.nodes.map((n) => [n.key, n]));
  const affected = new Map(scene.affected.map((a) => [a.key, a]));
  const from = new Map<string, SceneLink[]>();
  for (const l of scene.links) from.set(l.from, [...(from.get(l.from) ?? []), l]);
  const newTypes = new Set(scene.nodes.filter((n) => n.state === 'added' && TYPE_KINDS.has(n.kind)).map((n) => `${n.file} ${n.qualified}`));
  const items: { item: Item; weight: number }[] = [];
  const covered = new Set<string>();
  // Among changes of one sort, the better connected come first.
  const degree = new Map<string, number>();
  for (const l of scene.links) if (l.state !== 'context') for (const k of [l.from, l.to]) degree.set(k, (degree.get(k) ?? 0) + 1);
  const propose = (level: Level, n: SceneNode, reason0: string, weight = 0, keys: string[] = [], id = `${level} ${n.key}`, title = displayName(n), modules = [moduleKeyOf(n.file)]): void => {
    let reason = reason0;
    const hint = id.startsWith('module ') ? '' : patternPhrase(n);
    if (hint) reason = `${reason}; ${hint}`;
    const bonus = level === 'structure' ? Math.min(9, degree.get(n.key) ?? 0) : 0;
    items.push({ item: { id, level, title, reason, focus: n.key, keys: [n.key, ...keys], inTest: isTestPath(n.file), modules }, weight: weight + bonus });
    covered.add(n.key);
  };

  for (const m of scene.modules ?? []) {
    const links = m.links.map((i) => scene.links[i]!);
    const reason = m.cycle ? 'new dependency between modules, and it closes a cycle' : 'new dependency between modules';
    propose('attention', byKey.get(links[0]!.from)!, reason, m.cycle ? 900 : 100, links.flatMap((l) => [l.from, l.to]), `module ${m.from} ${m.to}`, `${m.from} now depends on ${m.to}`, [m.from, m.to]);
  }
  covered.clear();

  for (const n of scene.nodes) {
    const links = from.get(n.key) ?? [];
    const isa = links.filter((l) => isIsa(l) && l.state !== 'context');
    // Inheritance of a type that already existed changes what its users get. A
    // function "implements" a type only by typing a local object literal.
    const reshaped = n.state !== 'added' && n.state !== 'removed' && !CALLABLE.has(n.kind) && isa.length > 0;
    const hit = affected.get(n.key);
    const calledAcross = links.filter((l) => l.kind === 'CALLS' && l.state === 'added' && byKey.get(l.to)!.file !== n.file);
    const targets = (ls: SceneLink[]): string => list(ls.map((l) => displayName(byKey.get(l.to)!)), 3);
    if (n.state === 'context' && !reshaped) continue;
    const what = n.state === 'removed' ? 'removed' : n.state === 'renamed' ? `renamed from ${previousDisplay(n)}` : n.signature ? 'signature changed' : '';
    const fact = n.edit?.facts[0] ? briefly(n.edit.facts[0]) : '';
    if (hit) {
      propose('attention', n, `${n.signature && fact ? fact : what}, ${callersPhrase(hit.callers)}`, 500 + hit.callers, (hit.who ?? []).map((w) => w.key));
      continue;
    }
    if (reshaped && !isTestPath(n.file)) {
      const phrase = isa.map((l) => `${l.state === 'removed' ? 'no longer ' : 'now '}${relationLabel(l.kind)} ${displayName(byKey.get(l.to)!)}`);
      const sure = isa.some((l) => !l.uncertain);
      propose(sure ? 'attention' : 'structure', n, `inheritance changed: ${sure ? '' : 'probably '}${list(phrase, 3)}`, 200, isa.map((l) => l.to));
      continue;
    }
    if (isTestPath(n.file)) {
      propose('detail', n, `in a test: ${n.state === 'changed' ? fact || 'changed' : what || 'new'}`);
      continue;
    }
    const member = n.state === 'added' && newTypes.has(`${n.file} ${parentOf(n.qualified)}`) && parentOf(n.qualified) !== n.qualified;
    const neighbours = links.filter((l) => l.state === 'added').map((l) => l.to);
    if (n.state === 'added' && TYPE_KINDS.has(n.kind)) {
      propose('structure', n, `new ${word(n.kind)}`, 80, neighbours);
    } else if (n.state === 'added' && !member && CALLABLE.has(n.kind) && isPublic(n)) {
      propose('structure', n, `new exported ${word(n.kind)}`, 60, neighbours);
    } else if (what && isPublic(n)) {
      propose('structure', n, `exported ${word(n.kind)} ${n.signature && fact ? `changed: ${fact}` : what}, no known callers affected`, 50);
    } else if (n.state === 'changed' && n.edit?.effect === 'behaviour') {
      propose('structure', n, fact, 40, neighbours);
    } else if (calledAcross.length) {
      const sure = calledAcross.some((l) => !l.uncertain);
      propose('structure', n, `new call across files: ${sure ? '' : 'probably '}calls ${targets(calledAcross)}`, 20, calledAcross.map((l) => l.to));
    } else if (n.state === 'added') {
      propose('detail', n, member ? `part of new type ${parentOf(n.qualified)}` : `new private ${word(n.kind)}`, 0, neighbours);
    } else if (n.state === 'changed' && !n.signature) {
      propose('detail', n, fact || 'code inside changed', n.edit?.effect === 'layout' ? -1 : 0, neighbours);
    } else {
      propose('detail', n, `private ${word(n.kind)} ${what}`);
    }
  }

  // Connections that changed although neither end did: still listed.
  const ends = new Set(scene.links.filter((l) => l.state !== 'context').flatMap((l) => [l.from, l.to]).filter((k) => covered.has(k)));
  for (const [key, links] of from) {
    const n = byKey.get(key)!;
    const loose = links.filter((l) => l.state !== 'context' && !covered.has(l.to));
    if (n.state !== 'context' || covered.has(key) || ends.has(key) || loose.length === 0) continue;
    propose('detail', n, 'connections changed', 0, loose.map((l) => l.to));
  }

  const rank: Record<Level, number> = { attention: 0, structure: 1, detail: 2 };
  return items
    .sort((a, b) => rank[a.item.level] - rank[b.item.level] || b.weight - a.weight || a.item.title.localeCompare(b.item.title))
    .map((x) => x.item);
}

/**
 * The part of a scene one item is about: the change and its direct neighbours,
 * at most {@link MAX_PICTURE} boxes. `hidden` is how many neighbours were left out.
 */
export function itemScene(scene: Scene, item: Item): { scene: Scene; hidden: number } {
  const hit = scene.affected.find((a) => a.key === item.focus);
  const nodes = new Map<string, SceneNode>((hit?.who ?? []).map((w) => [w.key, w]));
  for (const n of scene.nodes) nodes.set(n.key, n);
  const near = scene.links.flatMap((l) => (l.from === item.focus ? [l.to] : l.to === item.focus ? [l.from] : []));
  near.sort((a, b) => Number(nodes.get(a)!.state === 'context') - Number(nodes.get(b)!.state === 'context'));
  const all = [...new Set([...item.keys, ...near])];
  const keys = new Set(all.slice(0, MAX_PICTURE));
  const links: SceneLink[] = scene.links.filter((l) => keys.has(l.from) && keys.has(l.to));
  for (const w of hit?.who ?? []) {
    // A call the scene already draws, as new or as kept, is not drawn twice.
    const drawn = links.some((l) => l.kind === 'CALLS' && l.from === w.key && l.to === item.focus && l.state !== 'removed');
    if (keys.has(w.key) && !drawn) links.push({ from: w.key, to: item.focus, kind: 'CALLS', state: 'context', uncertain: false });
  }
  const picked = [...keys].map((k) => nodes.get(k)!);
  const files = new Set(picked.map((n) => n.file));
  return {
    scene: {
      v: 1,
      id: item.id,
      at: scene.at,
      files: scene.files.filter((f) => files.has(f.path)),
      nodes: picked,
      links,
      affected: hit ? [hit] : [],
      writing: [],
      omitted: 0,
      ...(scene.source ? { source: scene.source } : {}),
    },
    hidden: all.length - keys.size,
  };
}
