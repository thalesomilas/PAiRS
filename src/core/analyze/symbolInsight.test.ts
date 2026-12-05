import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { resolveSymbolAt, symbolInsight } from './symbolInsight';

const FILES = {
  'src/base.ts': ['export class Base {', '  hello(): string {', "    return 'hi';", '  }', '}', ''].join('\n'),
  'src/impl.ts': [
    "import { Base } from './base';",
    'export class Impl extends Base {',
    '  run(): string {',
    '    return helper();',
    '  }',
    '}',
    'export function helper(): string {',
    "  return 'x';",
    '}',
    'export function main(): void {',
    '  helper();',
    '}',
    '',
  ].join('\n'),
};

describe('symbolInsight', () => {
  let store: SqliteCodeStore;
  beforeAll(async () => {
    ({ store } = await indexProject(FILES));
  });
  afterAll(() => store.dispose());

  it('resolves a declaration on its own line', async () => {
    const hit = await resolveSymbolAt(store, 'src/impl.ts', 7, 'helper');
    expect(hit?.symbol.name).toBe('helper');
    expect(hit?.symbol.kind).toBe('function');
  });

  it('resolves a call site through the enclosing symbol', async () => {
    const hit = await resolveSymbolAt(store, 'src/impl.ts', 11, 'helper');
    expect(hit?.symbol.startLine).toBe(7);
  });

  it('returns null for unknown names', async () => {
    expect(await resolveSymbolAt(store, 'src/impl.ts', 11, 'nope')).toBeNull();
  });

  it('lists callers of a function at their call sites, recent files first', async () => {
    const hit = await resolveSymbolAt(store, 'src/impl.ts', 7, 'helper');
    const ins = await symbolInsight(store, hit!.symbol, { recentFiles: ['src/impl.ts'] });
    const callers = ins.sections.find((s) => s.title === 'Callers');
    expect(callers?.refs.map((r) => r.symbol.name).sort()).toEqual(['main', 'run']);
    const main = callers!.refs.find((r) => r.symbol.name === 'main')!;
    expect(main.line).toBe(11);
    expect(main.fuzzy).toBe(false);
  });

  it('shows supertypes and subtypes for a class', async () => {
    const impl = await resolveSymbolAt(store, 'src/impl.ts', 2, 'Impl');
    const ins = await symbolInsight(store, impl!.symbol);
    expect(ins.sections.find((s) => s.title === 'Extends / implements')?.refs[0]?.symbol.name).toBe('Base');
    expect(ins.sections.find((s) => s.title === 'Members')?.refs.map((r) => r.symbol.name)).toContain('run');

    const base = await resolveSymbolAt(store, 'src/base.ts', 1, 'Base');
    const baseIns = await symbolInsight(store, base!.symbol);
    expect(baseIns.sections.find((s) => s.title === 'Subtypes')?.refs[0]?.symbol.name).toBe('Impl');
  });
});

describe('resolveSymbolAt never guesses between fuzzy targets (G3)', () => {
  it('returns null when a name-only call could be either of two same-named methods', async () => {
    const { store } = await indexProject({
      'src/a.js': 'export class A {\n  render() {}\n}\n',
      'src/b.js': 'export class B {\n  render() {}\n}\n',
      'src/use.js': 'export function go(x) {\n  x.render();\n}\n',
    });
    try {
      const hit = await resolveSymbolAt(store, 'src/use.js', 2, 'render');
      expect(hit).toBeNull();
    } finally {
      store.dispose();
    }
  });
});
