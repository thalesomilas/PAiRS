/**
 * Turns a {@link Scene} into plain sentences, told in the order a person would
 * explain a change: where, what is new, how it connects, what changed, what
 * went away, who may be affected. Fixed templates over facts: what an edit did
 * comes from edits.ts, what a symbol is for from its doc comment.
 */

import { moduleKeyOf } from '../analyze/moduleMap';
import { isTestPath } from '../indexer/types';
import type { Scene, SceneLink, SceneNode, Since } from './capture';
import type { CodeLine } from './edits';

export type Tone = 'info' | 'added' | 'changed' | 'removed' | 'warn';

export interface Beat {
  tone: Tone;
  title: string;
  text: string;
  /** What the symbol is for: the author's doc comment. */
  quote?: string;
  /** Further facts. */
  points?: string[];
  /** Some of the changed lines. */
  code?: CodeLine[];
  /** Node keys this sentence is about. */
  focus: string[];
  /** Indices into `scene.links`. */
  links: number[];
}

const TYPE_KINDS = new Set(['class', 'struct', 'interface', 'trait', 'enum']);
const KIND_WORD: Record<string, string> = {
  fn: 'function', var: 'variable', const: 'constant', param: 'parameter', impl: 'implementation block', mod: 'module', static: 'static value',
};
const word = (kind: string): string => KIND_WORD[kind] ?? kind;
const plural = (w: string, n: number): string => (n === 1 ? w : w.endsWith('s') ? `${w}es` : w.endsWith('y') ? `${w.slice(0, -1)}ies` : `${w}s`);
const baseName = (file: string): string => file.slice(file.lastIndexOf('/') + 1);

/** `Owner.name` for a member; never a bare ".name" when the owner is missing. */
export function displayName(n: SceneNode): string {
  if (n.kind === 'module') return n.name;
  return n.qualified.replace(/::/g, '.').replace(/^\.+/, '') || n.name;
}

/** `previousName` is the bare old name: give it the owner the new name has. */
export function previousDisplay(n: SceneNode): string {
  const now = displayName(n);
  const dot = now.lastIndexOf('.');
  return n.previousName ? (dot > 0 ? `${now.slice(0, dot + 1)}${n.previousName}` : n.previousName) : now;
}

export function list(items: string[], max = 4): string {
  const shown = items.slice(0, max);
  if (items.length > max) shown.push(`${items.length - max} more`);
  return shown.length < 2 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** The verb phrase for a relation, as drawn on an arrow. */
export function relationLabel(kind: string): string {
  switch (kind) {
    case 'EXTENDS':
      return 'is a kind of';
    case 'IMPLEMENTS':
      return 'follows the contract of';
    case 'CALLS':
      return 'calls';
    case 'READS':
      return 'reads';
    case 'WRITES':
      return 'writes';
    case 'IMPORTS':
      return 'imports';
    default:
      return 'relies on';
  }
}

/** A fact about `name`: "It now returns 1." reads "run now returns 1." */
export function factAbout(name: string, fact: string): string {
  if (fact.startsWith('It ')) return `${name} ${fact.slice(3)}`;
  if (fact.startsWith('Its ')) return `${name}: its ${fact.slice(4)}`;
  return `In ${name}: ${fact[0]!.toLowerCase()}${fact.slice(1)}`;
}

/** Most telling first. */
const EFFECT_ORDER = { behaviour: 0, other: 1, layout: 2 } as const;
/** Changed symbols told one by one; the rest share a sentence. */
const MAX_TOLD = 4;

function verb(l: SceneLink): string {
  return `${l.uncertain ? 'probably ' : ''}${relationLabel(l.kind)}`;
}

/** "calls a and b and relies on C" for links sharing a source. */
function verbClauses(links: readonly SceneLink[], nameOf: (key: string) => string): string {
  const groups = new Map<string, string[]>();
  for (const l of links) groups.set(verb(l), [...new Set([...(groups.get(verb(l)) ?? []), nameOf(l.to)])]);
  return list([...groups].map(([v, names]) => `${v} ${list(names)}`));
}

function summary(scene: Scene): string {
  const where = scene.files.length === 1 ? baseName(scene.files[0]!.path) : scene.files.length ? `${scene.files.length} files` : list(scene.writing.map(baseName));
  const parts: string[] = [];
  for (const [state, label] of [['added', 'new'], ['changed', 'changed'], ['renamed', 'renamed'], ['removed', 'removed']] as const) {
    const of = scene.nodes.filter((n) => n.state === state);
    if (of.length === 0) continue;
    const kinds = new Set(of.map((n) => n.kind));
    parts.push(`${of.length} ${label} ${plural(kinds.size === 1 ? word(of[0]!.kind) : 'item', of.length)}`);
  }
  if (parts.length === 0 && scene.links.length) parts.push('connections changed');
  if (parts.length === 0) parts.push('still being written');
  return `${where}: ${list(parts, 4)}`;
}

const keep = <T>(xs: readonly T[], pred: (x: T) => boolean): T[] => xs.flatMap((x) => (pred(x) ? [x] : []));
const firstOf = <T>(xs: readonly T[], pred: (x: T) => boolean): T | undefined => {
  for (const x of xs) if (pred(x)) return x;
  return undefined;
};
const unchangedPlaces = (n: number): string => (n === 1 ? '1 place that this edit did not change' : `${n} places that this edit did not change`);

/** What a signature change leaves wrong for callers that stayed as they were, from the facts edits.ts told. */
function signatureRisk(facts: readonly string[], many: boolean): string {
  const they = many ? 'They' : 'It';
  const has = (re: RegExp): boolean => facts.some((f) => f.search(re) >= 0);
  const risks = [
    has(/^It now also needs /) && `${they} may not pass what it now needs.`,
    has(/^It now takes .* in place of |^It no longer takes /) && `${they} may still pass the old parameters.`,
    has(/^Its parameter /) && `${they} may pass a value of the old type.`,
    has(/different order/) && `${they} may pass the values in the old order.`,
    has(/^It (now|no longer) (gives back|says it gives back)/) && `${they} may expect the old result.`,
  ].flatMap((r) => (r ? [r] : []));
  if (risks.length) return risks.slice(0, 2).join(' ');
  return has(/^It now also accepts /) && facts.every((f) => f.startsWith('It now also accepts ')) ? `The new parameter is optional, so ${many ? 'they' : 'it'} should still fit.` : `${they} may pass the wrong values.`;
}

/** The "Check" sentence: only what the scene proves, that these callers were not touched by the edit. */
export function checkText(n: SceneNode, callers: number): string {
  const name = displayName(n);
  const left = unchangedPlaces(callers);
  const calls = callers === 1 ? 'calls' : 'call';
  if (n.state === 'removed') return `${left} still ${calls} ${name}, which was removed. Each one needs a look.`;
  if (n.state === 'renamed') return `${left} still ${calls === 'calls' ? 'uses' : 'use'} the old name ${previousDisplay(n)}, but it is now called ${name}.`;
  if (n.signature) return `${left} still ${calls} ${name} the old way. ${signatureRisk(n.edit?.facts ?? [], callers > 1)}`;
  return `${left} ${calls} ${name}. Make sure ${callers === 1 ? 'it still fits' : 'they still fit'}.`;
}

/** A fact about a subject that is more than a name: "It now returns 1." reads "In a.ts, the function f now returns 1." */
function sayFact(subject: string, fact: string): string {
  if (fact.startsWith('It ')) return `${subject} ${fact.slice(3)}`.replace(/\.$/, '');
  const rest = `${fact[0]!.toLowerCase()}${fact.slice(1)}`.replace(/\.$/, '');
  return fact.startsWith('Its ') ? `${subject} changed: ${rest}` : `${subject}: ${rest}`;
}

const folderWords = (f: string): string => (f === '.' ? 'the top folder' : f);
const inheritsLink = (l: SceneLink): boolean => l.kind === 'EXTENDS' || l.kind === 'IMPLEMENTS';

/** The picked item in one sentence: where, what happened, how big it is. Facts of the scene only; `net` counts what the picture leaves out. */
export function itemSentence(scene: Scene, net: Scene, item: { id: string; title: string; reason: string; focus: string }): string {
  const byKey = new Map([...net.nodes, ...scene.nodes].map((n) => [n.key, n]));
  const module = item.id.startsWith('module ') ? firstOf(net.modules ?? [], (m) => item.id === `module ${m.from} ${m.to}`) : undefined;
  if (module) {
    const links = module.links.flatMap((i) => (net.links[i] ? [net.links[i]!] : []));
    const e = firstOf(links, (l) => byKey.has(l.from) && byKey.has(l.to));
    const eg = e ? `, for example ${displayName(byKey.get(e.from)!)} ${verb(e)} ${displayName(byKey.get(e.to)!)}` : '';
    return `${folderWords(module.from)} now depends on ${folderWords(module.to)}, which it did not before: ${links.length} new connection${links.length === 1 ? '' : 's'}${eg}.${module.cycle ? ' That closes a dependency cycle between folders.' : ''}`;
  }
  const n = byKey.get(item.focus);
  if (!n) return `${item.title}: ${item.reason}.`;
  const name = displayName(n);
  const noun = `${word(n.kind)} ${name}`;
  const file = isTestPath(n.file) ? `${baseName(n.file)} (a test)` : baseName(n.file);
  const subject = `In ${file}, the ${noun}`;
  const hit = firstOf([...scene.affected, ...net.affected], (a) => a.key === n.key);
  const out = keep(scene.links, (l) => l.from === n.key && l.state !== 'context');
  const phrase = (ls: SceneLink[]): string => verbClauses(ls, (key) => displayName(byKey.get(key)!));
  const reshaped = n.state !== 'added' && n.state !== 'removed' && !['function', 'fn', 'method'].includes(n.kind) && out.some(inheritsLink);
  let text: string;
  if (n.state === 'added') {
    const members = TYPE_KINDS.has(n.kind) ? keep(net.nodes, (m) => m.state === 'added' && m.file === n.file && m.qualified.startsWith(`${n.qualified}.`)).length : 0;
    const uses = keep(out, (l) => l.state === 'added');
    text = `New ${noun} in ${file}${members ? ` with ${members} new member${members === 1 ? '' : 's'}` : ''}${uses.length ? `, which ${phrase(uses)}` : ''}`;
  } else if (n.state === 'removed') {
    text = `${subject} was removed`;
  } else if (n.state === 'renamed') {
    text = `${subject} was renamed from ${previousDisplay(n)}`;
  } else if (reshaped) {
    const on = keep(out, (l) => inheritsLink(l) && l.state === 'added');
    const off = keep(out, (l) => inheritsLink(l) && l.state === 'removed');
    text = `${subject} ${[on.length ? `now ${phrase(on)}` : '', off.length ? `no longer ${phrase(off)}` : ''].flatMap((x) => (x ? [x] : [])).join(' and ')}`;
  } else if (n.state === 'changed') {
    const fact = n.edit?.facts[0];
    const { before, after } = n.signature ?? {};
    text = fact ? sayFact(subject, fact) : n.signature ? `${subject} has a new signature${before && after ? `: ${before} became ${after}` : ''}` : `The code inside the ${noun} in ${file} changed`;
  } else {
    text = `The ${n.kind === 'module' ? `module ${name}` : `${noun} in ${file}`} did not change itself, but its connections did: ${phrase(out)}`;
  }
  const s = hit?.callers === 1 ? 's' : '';
  const size = !hit ? '' : n.state === 'removed' ? `, and ${unchangedPlaces(hit.callers)} still call${s} it` : n.state === 'renamed' ? `, and ${unchangedPlaces(hit.callers)} still use${s} the old name` : `. ${unchangedPlaces(hit.callers)} call${s} it as before`;
  return `${text}${size}.`;
}

/** The whole picture in a few sentences: how many files and symbols (of those `within` the scope looked at), which one matters most, what needs a look. */
export function wholeSentence(net: Scene, items: readonly { id: string; title: string; reason: string; focus: string }[], since: Since, attention: number, within: (file: string) => boolean = () => true): string {
  const changed = keep(net.nodes, (n) => n.state !== 'context' && within(n.file));
  const touched = keep(net.files, (f) => within(f.path));
  const count = (...states: string[]): number => keep(changed, (n) => states.includes(n.state)).length;
  const parts = [[count('added'), 'new'], [count('changed', 'renamed'), 'changed'], [count('removed'), 'removed']].flatMap(([n, w]) => (n ? [`${n} ${w}`] : []));
  const folders = [...new Set(touched.map((f) => moduleKeyOf(f.path)))];
  const where = folders.length === 1 ? `in ${folderWords(folders[0]!)}` : `across ${folders.length} folders`;
  const files = `${touched.length} file${touched.length === 1 ? '' : 's'}`;
  const when = since === 'session' ? 'during this session' : 'since you last looked';
  const top = items[0] && itemSentence(net, net, items[0]);
  const doc = items[0] && docOfNode(net, items[0].focus);
  const lead = top ? ` Most important: ${top.replace(/^In /, 'in ').replace(/\.$/, '')}.${doc ? ` Its comment says: “${doc}”` : ''}` : '';
  const need = attention ? ` ${attention} ${attention === 1 ? 'change needs' : 'changes need'} a look.` : '';
  return `${files} changed ${when}, ${where}${parts.length ? `: ${list(parts)} ${changed.length === 1 ? 'symbol' : 'symbols'}` : ''}.${lead}${need}`;
}

const docOfNode = (net: Scene, key: string): string | undefined => firstOf(net.nodes, (n) => n.key === key)?.doc;

export function headline(scene: Scene): string {
  return summary(scene);
}

export function narrate(scene: Scene): Beat[] {
  const byKey = new Map(scene.nodes.map((n) => [n.key, n]));
  const nameOf = (key: string): string => displayName(byKey.get(key)!);
  const used = new Set<number>();
  const beats: Beat[] = [];
  // An unchanged caller loses its link only because its target is gone: the Check sentence says so, not "no longer calls".
  const orphaned = scene.links.flatMap((l, i) => (l.state === 'removed' && byKey.get(l.from)?.state === 'context' && byKey.get(l.to)?.state === 'removed' ? [i] : []));
  for (const i of orphaned) used.add(i);
  const linksWhere = (pred: (l: SceneLink) => boolean): number[] => scene.links.flatMap((l, i) => (!used.has(i) && pred(l) ? [i] : []));
  const push = (tone: Tone, title: string, text: string, focus: string[], links: number[] = [], about?: SceneNode, points: string[] = []): void => {
    for (const i of links) used.add(i);
    const ends = links.flatMap((i) => [scene.links[i]!.from, scene.links[i]!.to]);
    beats.push({
      tone,
      title,
      text,
      focus: [...new Set([...focus, ...ends])],
      links,
      ...(about?.doc ? { quote: about.doc } : {}),
      ...(points.length ? { points } : {}),
      ...(about?.edit?.code.length ? { code: about.edit.code } : {}),
    });
  };
  const clauses = (idx: number[]): string => verbClauses(idx.map((i) => scene.links[i]!), nameOf);

  push('info', 'What is happening', `${summary(scene)}.`, scene.nodes.filter((n) => n.state !== 'context').map((n) => n.key));

  const added = scene.nodes.filter((n) => n.state === 'added');
  const types = added.filter((n) => TYPE_KINDS.has(n.kind));
  const others = added.filter((n) => !TYPE_KINDS.has(n.kind));
  const introduce = (n: SceneNode): void => {
    const own = linksWhere((l) => l.state === 'added' && l.from === n.key);
    const text = `New ${word(n.kind)} ${displayName(n)}${own.length ? `. It ${clauses(own)}` : ''}.`;
    push('added', 'New', text, [n.key], own, n);
  };
  const group = (nodes: SceneNode[]): void => {
    const kinds = new Set(nodes.map((n) => n.kind));
    const noun = plural(kinds.size === 1 ? word(nodes[0]!.kind) : 'item', nodes.length);
    const keys = new Set(nodes.map((n) => n.key));
    push('added', 'New', `${nodes.length} new ${noun}: ${list(nodes.map(displayName), 6)}.`, [...keys], linksWhere((l) => l.state === 'added' && keys.has(l.from)));
  };
  types.slice(0, 4).forEach(introduce);
  if (types.length > 4) group(types.slice(4));
  if (others.length > 4) group(others);
  else others.forEach(introduce);

  for (const n of scene.nodes.filter((x) => x.state === 'renamed')) {
    push('changed', 'Renamed', `${previousDisplay(n)} is now called ${displayName(n)}.`, [n.key], [], n);
  }

  // Rewiring and new or dropped connections, told per source.
  const sources = [...new Set(linksWhere((l) => l.state !== 'context').map((i) => scene.links[i]!.from))];
  for (const from of sources) {
    const on = linksWhere((l) => l.from === from && l.state === 'added');
    const off = linksWhere((l) => l.from === from && l.state === 'removed');
    const source = byKey.get(from)!;
    if (source.state === 'removed') {
      for (const i of off) used.add(i);
      continue;
    }
    if (on.length && off.length) {
      // One verb only fits if every link shares the kind and the certainty.
      const kinds = new Set([...on, ...off].map((i) => verb(scene.links[i]!)));
      const to = (idx: number[]): string => list(idx.map((i) => nameOf(scene.links[i]!.to)));
      const text =
        kinds.size === 1
          ? `${displayName(source)} now ${verb(scene.links[on[0]!]!)} ${to(on)} instead of ${to(off)}.`
          : `${displayName(source)} now ${clauses(on)}, and no longer ${clauses(off)}.`;
      push('changed', 'Rewired', text, [from], [...on, ...off]);
    } else if (on.length) {
      push('added', 'Connected', `${displayName(source)} now ${clauses(on)}.`, [from], on);
    } else if (off.length) {
      push('removed', 'Disconnected', `${displayName(source)} no longer ${clauses(off)}.`, [from], off);
    }
  }

  const changed = scene.nodes.filter((n) => n.state === 'changed');
  const order = (n: SceneNode): number => (n.signature ? -1 : EFFECT_ORDER[n.edit?.effect ?? 'other']);
  const known = changed.filter((n) => n.signature || n.edit?.facts.length || n.edit?.code.length).sort((a, b) => order(a) - order(b));
  const told = known.slice(0, MAX_TOLD);
  for (const n of told) {
    const [first, ...more] = n.edit?.facts ?? [];
    const { before, after } = n.signature ?? {};
    const plain = !n.signature ? `The code inside ${displayName(n)} changed.` : before && after ? `The signature of ${displayName(n)} changed from ${before} to ${after}.` : `The signature of ${displayName(n)} changed.`;
    push('changed', 'Changed', first ? factAbout(displayName(n), first) : plain, [n.key], [], n, more);
  }
  const rest = changed.filter((n) => !told.includes(n));
  if (rest.length) push('changed', 'Changed', `The code inside ${list(rest.map(displayName))} ${told.length ? 'also ' : ''}changed.`, rest.map((n) => n.key));

  const removed = scene.nodes.filter((n) => n.state === 'removed');
  if (removed.length) {
    const text = removed.length === 1 ? `Removed ${word(removed[0]!.kind)} ${displayName(removed[0]!)}.` : `Removed ${list(removed.map(displayName), 6)}.`;
    push('removed', 'Removed', text, removed.map((n) => n.key));
  }

  for (const a of scene.affected.slice(0, 3)) {
    const n = byKey.get(a.key)!;
    const from = (a.who ?? []).map(displayName);
    const shown = [...linksWhere((l) => l.state === 'context' && l.to === a.key), ...keep(orphaned, (i) => scene.links[i]!.to === a.key)];
    push('warn', 'Check', `${checkText(n, a.callers)}${from.length ? ` Called from ${list(from)}.` : ''}`, [n.key], shown);
  }
  if (scene.writing.length) push('warn', 'Waiting', `${list(scene.writing.map(baseName))} does not parse yet. It will be shown once it does.`, []);
  if (scene.omitted) push('info', 'Large change', `${scene.omitted} more changed items are not listed.`, []);
  return beats;
}
