import { describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import { antiPatterns, paramCount, typeAntiPatterns, DEFAULT_THRESHOLDS, antiPatternLabel } from './antiPatterns';

const body = (n: number): string => Array.from({ length: n }, (_, i) => `  const v${i} = ${i};`).join('\n');

describe('paramCount', () => {
  it('counts top-level params only', () => {
    expect(paramCount('()')).toBe(0);
    expect(paramCount('(a, b: Map<string, number>, c = (x, y) => x, {d, e}: Opts): void')).toBe(4);
    expect(paramCount('(self, a, b)')).toBe(2);
    expect(paramCount(null)).toBe(0);
  });
});

describe('antiPatterns', () => {
  it('finds long methods, long param lists and god classes with evidence', async () => {
    const methods = Array.from({ length: 12 }, (_, i) => `  m${i}(): number { return ${i}; }`).join('\n');
    const { store } = await indexProject({
      'src/a.ts': `export function big(a: number, b: number, c: number, d: number, e: number, f: number): number {\n${body(90)}\n  return a;\n}\nexport class Wide {\n${methods}\n}\n`,
    });
    const r = await antiPatterns(store, { thresholds: { godMembers: 10 } });
    const kinds = r.findings.map((f) => `${f.kind}:${f.symbol.name}`);
    expect(kinds).toContain('long_method:big');
    expect(kinds).toContain('long_params:big');
    expect(kinds).toContain('god_class:Wide');
    expect(r.findings.find((f) => f.kind === 'god_class')!.evidence).toMatch(/12 members/);
    expect(r.findings[0]!.severity).toBeGreaterThanOrEqual(r.findings[r.findings.length - 1]!.severity);

    const only = await antiPatterns(store, { kinds: ['long_params'], limit: 1 });
    expect(only.findings.map((f) => f.kind)).toEqual(['long_params']);
    expect((await antiPatterns(store, { path: 'nope/' })).total).toBe(0);
    expect(DEFAULT_THRESHOLDS.longMethodLines).toBe(80);
  });

  it('finds a type cycle, deep inheritance, and per-seed findings', async () => {
    const { store } = await indexProject({
      'src/c.ts': `export class A { b(x: B): number { return x.a2(); } a1(): number { return 1; } }\nexport class B { a2(): number { return new A().a1(); } }\n` +
        `export class L0 { f(): void {} }\nexport class L1 extends L0 {}\nexport class L2 extends L1 {}\nexport class L3 extends L2 {}\nexport class L4 extends L3 {}\n`,
    });
    const r = await antiPatterns(store, { kinds: ['type_cycle', 'deep_inheritance'] });
    const cyc = r.findings.find((f) => f.kind === 'type_cycle');
    expect(cyc?.evidence).toContain('A <-> B');
    expect(r.findings.find((f) => f.kind === 'deep_inheritance')?.evidence).toMatch(/depth 4: L4 > L3 > L2 > L1 > L0/);

    const [l4] = (await store.lookup('L4')) as { id: number }[];
    const mine = await typeAntiPatterns(store, (await store.get(l4!.id))!);
    expect(mine.map((f) => f.kind)).toEqual(['deep_inheritance']);
    expect(antiPatternLabel(mine)).toBe('⚠ Deep inheritance');
  });
});
