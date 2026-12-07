/**
 * Turns a {@link Scene} into plain sentences, told in the order a person would
 * explain a change: where, what is new, how it connects, what changed, what
 * went away, who may be affected. Fixed templates over facts: what an edit did
 * comes from edits.ts, what a symbol is for from its doc comment.
 */

import type { Scene, SceneLink, SceneNode } from './capture';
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

export function displayName(n: SceneNode): string {
  return n.kind === 'module' ? n.name : n.qualified.replace(/::/g, '.');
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

export function headline(scene: Scene): string {
  return summary(scene);
}

export function narrate(scene: Scene): Beat[] {
  const byKey = new Map(scene.nodes.map((n) => [n.key, n]));
  const nameOf = (key: string): string => displayName(byKey.get(key)!);
  const used = new Set<number>();
  const beats: Beat[] = [];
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
  /** "calls a and b and relies on C" for links sharing a source. */
  const clauses = (idx: number[]): string => {
    const groups = new Map<string, string[]>();
    for (const i of idx) {
      const l = scene.links[i]!;
      groups.set(verb(l), [...(groups.get(verb(l)) ?? []), nameOf(l.to)]);
    }
    return list([...groups].map(([v, names]) => `${v} ${list(names)}`));
  };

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
    push('changed', 'Renamed', `${n.previousName} is now called ${displayName(n)}.`, [n.key], [], n);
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
    const who = a.callers === 1 ? '1 place called' : `${a.callers} places called`;
    const shown = linksWhere((l) => l.state === 'context' && l.to === a.key);
    push('warn', 'Check', `${who} ${n.previousName ?? displayName(n)} before this change. Make sure ${a.callers === 1 ? 'it still fits' : 'they still fit'}.${from.length ? ` Called from ${list(from)}.` : ''}`, [n.key], shown);
  }
  if (scene.writing.length) push('warn', 'Waiting', `${list(scene.writing.map(baseName))} does not parse yet. It will be shown once it does.`, []);
  if (scene.omitted) push('info', 'Large change', `${scene.omitted} more changed items are not listed.`, []);
  return beats;
}
