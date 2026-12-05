import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import type { SymbolRecord } from '../indexer/types';
import { expandNode, relationGraph, type RelNode } from './relationGraph';
import { relationsHtml } from './relationGraphHtml';

const FILES = {
  'src/shapes.ts': [
    'export class Shape {',
    '  area(): number {',
    '    return 0;',
    '  }',
    '}',
    'export class Circle extends Shape {}',
    'export class Square extends Shape {}',
    '',
  ].join('\n'),
  'src/calls.ts': [
    'export function leaf(): number {',
    '  return 1;',
    '}',
    'export function mid(): number {',
    '  return leaf();',
    '}',
    'export function top(): number {',
    '  return mid();',
    '}',
    'export function entry(): number {',
    '  return top() + mid();',
    '}',
    'export function ping(n: number): number {',
    '  return n > 0 ? pong(n - 1) : 0;',
    '}',
    'export function pong(n: number): number {',
    '  return ping(n);',
    '}',
    '',
  ].join('\n'),
};

describe('relationGraph', () => {
  let store: SqliteCodeStore;
  const sym = async (name: string): Promise<SymbolRecord> => {
    const found = await store.lookup(name);
    const list = Array.isArray(found) ? found : found.candidates;
    expect(list.length).toBe(1);
    return list[0]!;
  };
  const names = (nodes: RelNode[], parent: string, side: 'in' | 'out'): string[] =>
    nodes.filter((n) => n.parent === parent && n.side === side).map((n) => n.name).sort();

  beforeAll(async () => {
    ({ store } = await indexProject(FILES));
  });
  afterAll(() => store.dispose());

  it('draws callers on the left and callees on the right, two levels deep', async () => {
    const g = await relationGraph(store, await sym('mid'), { depth: 2 });
    expect(g.inTitle).toBe('Callers');
    expect(g.outTitle).toBe('Calls');
    expect(names(g.nodes, 'c', 'in')).toEqual(['entry', 'top']);
    expect(names(g.nodes, 'c', 'out')).toEqual(['leaf']);
    expect(g.inCount).toBe(2);
    expect(g.outCount).toBe(1);
    // Second level: top's caller is entry.
    const top = g.nodes.find((n) => n.name === 'top' && n.parent === 'c')!;
    expect(names(g.nodes, top.key, 'in')).toEqual(['entry']);
    // Call sites are in the caller's file at the call line.
    expect(top.site).toEqual({ file: 'src/calls.ts', line: 8 });
    expect(top.rel).toBe('calls');
  });

  it('counts what lies beyond the last level and expands it on demand', async () => {
    const g = await relationGraph(store, await sym('leaf'), { depth: 1 });
    const mid = g.nodes.find((n) => n.name === 'mid')!;
    expect(mid.more).toBe(2); // top + entry
    const res = await expandNode(store, { key: mid.key, id: mid.id, kind: mid.kind, file: mid.file, side: 'in', depth: 1, path: [g.center.id, mid.id] });
    expect(res.nodes.map((n) => n.name).sort()).toEqual(['entry', 'top']);
    expect(res.nodes.every((n) => n.parent === mid.key && n.key.startsWith(`${mid.key}.`))).toBe(true);
  });

  it('marks recursion instead of looping', async () => {
    const g = await relationGraph(store, await sym('ping'), { depth: 4 });
    const pong = g.nodes.find((n) => n.name === 'pong' && n.parent === 'c' && n.side === 'out')!;
    const back = g.nodes.find((n) => n.parent === pong.key && n.side === 'out')!;
    expect(back.name).toBe('ping');
    expect(back.recursive).toBe(true);
    expect(g.nodes.some((n) => n.parent === back.key)).toBe(false);
  });

  it('shows subtypes on the left of a type and caps the fan-out', async () => {
    const g = await relationGraph(store, await sym('Shape'), { depth: 1 });
    expect(g.outTitle).toBe('Extends / implements');
    expect(names(g.nodes, 'c', 'in')).toEqual(['Circle', 'Square']);
    expect(g.nodes.filter((n) => n.parent === 'c').every((n) => n.rel === 'extends')).toBe(true);
    const capped = await relationGraph(store, await sym('Shape'), { depth: 1, maxPerNode: 1 });
    expect(capped.nodes.filter((n) => n.parent === 'c' && n.side === 'in')).toHaveLength(1);
    expect(capped.inHidden).toBe(1);
    expect(capped.inCount).toBe(2);
  });

  it('renders a self-contained page with a nonce CSP', () => {
    const html = relationsHtml('abc123', 'vscode-resource:');
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).toContain('<script nonce="abc123">');
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/https?:\/\//);
  });
});
