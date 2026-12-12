import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { createExecutors, type Executors } from './executors';
import { codeToolSchemas } from './tools';

const FILES = {
  'src/calls.ts': [
    'export function leaf(): number {',
    '  return 1;',
    '}',
    'export function mid(): number {',
    '  return leaf();',
    '}',
    'export function alt(): number {',
    '  return leaf();',
    '}',
    'export function top(): number {',
    '  return mid() + alt();',
    '}',
    'export function ping(n: number): number {',
    '  return n > 0 ? pong(n - 1) : leaf();',
    '}',
    'export function pong(n: number): number {',
    '  return ping(n);',
    '}',
    '',
  ].join('\n'),
  'src/main.ts': ['import { top } from "./calls";', 'export function main(): number {', '  return top();', '}', ''].join('\n'),
  'src/shapes.ts': [
    'export interface Named {',
    '  label(): string;',
    '}',
    'export class Shape implements Named {',
    '  sides = 0;',
    '  label(): string {',
    '    return "s";',
    '  }',
    '  area(): number {',
    '    return 0;',
    '  }',
    '}',
    'export class Circle extends Shape {}',
    '',
  ].join('\n'),
  'src/use.ts': [
    'import { Shape } from "./shapes";',
    'export function describe(s: Shape): string {',
    '  return s.label();',
    '}',
    'export function build(): Shape {',
    '  return new Shape();',
    '}',
    '',
  ].join('\n'),
};

describe('who_calls trees/paths and class_info', () => {
  let store: SqliteCodeStore;
  let x: Executors;
  beforeAll(async () => {
    ({ store } = await indexProject(FILES));
    x = createExecutors({ store });
  });
  afterAll(async () => {
    await store.dispose();
  });

  const call = (over: Partial<Record<string, unknown>>) => codeToolSchemas.who_calls.input.parse({ name: 'leaf', depth: 3, ...over });

  it('renders the callers tree, listing a repeated node once and omitting the path when unchanged', async () => {
    const out = await x.who_calls(call({ depth: 3 }));
    expect(out).toContain('callers of leaf [function]  src/calls.ts:1');
    expect(out).toMatch(/^ {2}mid:4$/m);
    expect(out).toMatch(/^ {4}top:10$/m);
    // top is reached through mid and alt: the second occurrence is marked, not re-expanded.
    expect(out).toMatch(/^ {4}top:10 \^$/m);
    // main lives in another file: path shown once, on that node only.
    expect(out).toMatch(/^ {6}main {2}src\/main\.ts:2$/m);
    expect(out.match(/src\/calls\.ts/g)).toHaveLength(1);
  });

  it('bounds depth and says so', async () => {
    const out = await x.who_calls(call({ depth: 2 }));
    expect(out).toContain('depth 2 reached');
    expect(out).not.toContain('main');
  });

  it('caps the node count with a +N more note', async () => {
    const out = await x.who_calls(call({ depth: 3, limit: 2 }));
    expect(out).toMatch(/\+\d+ more/);
  });

  it('lists shortest paths entry -> target, grouped by file', async () => {
    const out = await x.who_calls(call({ from: 'main', depth: 3 }));
    expect(out).toContain('2 path(s) main -> leaf, 3 hop(s) (paths under src/)');
    expect(out).toContain('main > top > mid > leaf');
    expect(out).toContain('main > top > alt > leaf');
    expect(out).toContain('calls.ts: ');
    expect(out.match(/src\/calls\.ts/g) ?? []).toHaveLength(0);
  });

  it('reports no path within the hop budget', async () => {
    expect(await x.who_calls(call({ from: 'main', depth: 2 }))).toContain('No call path main -> leaf within 2 hop(s)');
  });

  it('reports a missing symbol', async () => {
    expect(await x.who_calls(call({ name: 'nope_zzz' }))).toContain('No symbol named');
  });

  it('class_info bundles hierarchy, members and users by file', async () => {
    const out = await x.class_info(codeToolSchemas.class_info.input.parse({ name: 'Shape' }));
    expect(out).toContain('Shape [class]  shapes.ts:4-12 (paths under src/)');
    expect(out).toMatch(/extends\/implements: Named/);
    expect(out).toMatch(/subtypes: Circle/);
    expect(out).toMatch(/members \(\d+\):/);
    expect(out).toMatch(/method area:9/);
    expect(out).toMatch(/use\.ts: .*describe/);
    expect(out.match(/src\/use\.ts/g) ?? []).toHaveLength(0);
  });

  it('class_info on a type with no relations stays short', async () => {
    const out = await x.class_info(codeToolSchemas.class_info.input.parse({ name: 'Circle' }));
    expect(out).toContain('extends/implements: Shape');
    expect(out).toContain('subtypes: none');
  });
});
