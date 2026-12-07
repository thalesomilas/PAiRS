/**
 * Where the boxes go. Collaborators read left to right (user → used), parents
 * sit above their subtypes. A small scene keeps one layout for all its beats
 * so the picture does not jump; a big one is laid out sentence by sentence.
 */

import type { Scene } from './capture';
import { narrate, headline, displayName, itemSentence, relationLabel, type Beat } from './narrate';
import { itemScene, patternPhrase, type Item } from './rank';

export const MAX_BOXES = 12;
export const BOX = { w: 240, h: 82, gapX: 130, gapY: 50 };

export interface Box {
  key: string;
  x: number;
  y: number;
}

export interface Stage {
  boxes: Box[];
  /** Nodes of this beat that did not fit. */
  hidden: number;
}

export interface PlayScene {
  id: string;
  at: number;
  headline: string;
  files: string[];
  nodes: { key: string; name: string; kind: string; file: string; state: string; purpose?: string }[];
  links: { from: string; to: string; label: string; kind: string; state: string; uncertain: boolean }[];
  beats: (Beat & { stage: Stage })[];
}

export function layout(scene: Scene, keys: readonly string[]): Stage {
  const shown = [...new Set(keys)].slice(0, MAX_BOXES);
  const on = new Set(shown);
  const links = scene.links.filter((l) => on.has(l.from) && on.has(l.to));
  const isa = (k: string): boolean => k === 'EXTENDS' || k === 'IMPLEMENTS';
  const column = new Map(shown.map((k) => [k, 0]));
  // Longest path, bounded so that cycles settle.
  for (let pass = 0; pass < 3; pass++) {
    for (const l of links) {
      if (!isa(l.kind)) column.set(l.to, Math.min(3, Math.max(column.get(l.to)!, column.get(l.from)! + 1)));
    }
    for (const l of links) if (isa(l.kind)) column.set(l.to, column.get(l.from)!);
  }
  const order = [...shown];
  for (const l of links) {
    if (!isa(l.kind)) continue;
    const child = order.indexOf(l.from);
    const parent = order.indexOf(l.to);
    if (parent > child) {
      order.splice(parent, 1);
      order.splice(child, 0, l.to);
    }
  }
  const used = [...new Set(order.map((k) => column.get(k)!))].sort((a, b) => a - b);
  const rows = new Map<number, number>();
  const boxes = order.map((key) => {
    const c = used.indexOf(column.get(key)!);
    const row = rows.get(c) ?? 0;
    rows.set(c, row + 1);
    return { key, x: c * (BOX.w + BOX.gapX), y: row * (BOX.h + BOX.gapY) };
  });
  const tallest = Math.max(1, ...rows.values());
  for (const b of boxes) b.y += ((tallest - rows.get(b.x / (BOX.w + BOX.gapX))!) * (BOX.h + BOX.gapY)) / 2;
  return { boxes, hidden: new Set(keys).size - shown.length };
}

export function playScene(scene: Scene): PlayScene {
  const beats = narrate(scene);
  const whole = scene.nodes.length <= MAX_BOXES ? layout(scene, scene.nodes.map((n) => n.key)) : undefined;
  return {
    id: scene.id,
    at: scene.at,
    headline: headline(scene),
    files: scene.files.map((f) => f.path),
    nodes: scene.nodes.map((n) => ({ key: n.key, name: displayName(n), kind: n.kind, file: n.file, state: n.state, ...(n.doc ? { purpose: n.doc } : {}) })),
    links: scene.links.map((l) => ({ from: l.from, to: l.to, label: relationLabel(l.kind), kind: l.kind, state: l.state, uncertain: l.uncertain })),
    beats: beats.map((b) => ({ ...b, stage: whole ?? layout(scene, b.focus) })),
  };
}

const LEVEL_TITLE = { attention: 'Needs attention', structure: 'Worth knowing', detail: 'Detail' } as const;

/** One ranked item of a net scene, as something to play: it opens by saying why it surfaced. */
export function playItem(net: Scene, item: Item): PlayScene {
  const { scene, hidden } = itemScene(net, item);
  const play = playScene(scene);
  const left = hidden ? ` ${hidden} more neighbour${hidden === 1 ? ' is' : 's are'} not drawn.` : '';
  play.headline = `${item.title}: ${item.reason}`;
  // The first sentence says in plain words what happened to the item itself, and what it is for.
  const focus = scene.nodes.find((n) => n.key === item.focus);
  const hint = focus && patternPhrase(focus);
  const text = `${itemSentence(scene, net, item)}${hint ? ` Design hint: ${hint}.` : ''}${left}`;
  play.beats[0] = { ...play.beats[0]!, tone: item.level === 'attention' ? 'warn' : 'info', title: LEVEL_TITLE[item.level], text, ...(focus?.doc ? { quote: focus.doc } : {}) };
  return play;
}
