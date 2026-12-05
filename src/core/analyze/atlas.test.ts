import { describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import { atlas, renderAtlas } from './atlas';

const files = {
  'core/a.ts': `import { b } from '../util/b';\nexport function a() { return b(); }\n`,
  'core/c.ts': `export function c() { return 1; }\n`,
  'util/b.ts': `import { a } from '../core/a';\nexport function b() { return 2; }\nexport function again() { return a(); }\n`,
  'leaf/l.ts': `import { c } from '../core/c';\nexport function l() { return c(); }\n`,
  'core/a.test.ts': `import { a } from './a';\nexport function t() { a(); }\n`,
};

describe('atlas', () => {
  it('combines structure, churn and injected anti-patterns, ranked by risk', async () => {
    const { store } = await indexProject(files);
    const a = await atlas(store, {
      churn: async () =>
        new Map([
          ['util/b.ts', { commits: 9, added: 200, deleted: 50, lastChanged: 1 }],
          ['core/a.ts', { commits: 2, added: 5, deleted: 1, lastChanged: 1 }],
          ['core/a.test.ts', { commits: 5, added: 50, deleted: 0, lastChanged: 1 }],
        ]),
      antiPatternsByModule: async (mods) => new Map(mods.includes('leaf') ? [['leaf', { count: 3, top: ['god-class'] }]] : []),
    });
    const by = new Map(a.rows.map((r) => [r.module, r]));
    expect([...by.keys()].sort()).toEqual(['core', 'leaf', 'util']);
    expect(a.cycles.flat().sort()).toEqual(['core', 'util']);
    expect(by.get('util')!.inCycle).toBe(true);
    expect(by.get('leaf')!.inCycle).toBe(false);
    expect(by.get('util')!.churn).toEqual({ commits: 9, lines: 250 });
    expect(by.get('util')!.hotspots[0]!.file).toBe('util/b.ts');
    expect(by.get('core')!.churn!.commits).toBe(2); // test file excluded
    expect(by.get('leaf')!.antiPatterns).toEqual({ count: 3, top: ['god-class'] });
    expect(by.get('core')!.testRatio).toBeGreaterThan(0);
    expect(by.get('leaf')!.testRatio).toBe(0);
    expect(by.get('util')!.publicSurface).toBe(2);
    expect(a.rows[0]!.risk).toBeGreaterThanOrEqual(a.rows[1]!.risk);
    expect(a.rows[0]!.module).toBe('util');
    expect(a.rows[0]!.why).toContain('in cycle');
    for (const r of a.rows) expect(r.risk).toBeGreaterThanOrEqual(0), expect(r.risk).toBeLessThanOrEqual(100);
    expect(a.layerViolations.length).toBeGreaterThan(0);
  });

  it('works without churn / anti-patterns and honours limit', async () => {
    const { store } = await indexProject(files);
    const a = await atlas(store, { limit: 1 });
    expect(a.rows).toHaveLength(1);
    expect(a.totalModules).toBe(3);
    expect(a.rows[0]!.churn).toBeNull();
    expect(a.totals.hasChurn).toBe(false);
  });

  it('renderAtlas is compact prose', async () => {
    const { store } = await indexProject(files);
    const text = renderAtlas(await atlas(store, { churn: async () => new Map() }), 2);
    expect(text).toMatch(/^Atlas: 3 modules/);
    expect(text).toContain('Riskiest modules:');
    expect(text).toContain('... 1 more modules');
    expect(text).toMatch(/Cycle: (core|util) <-> (core|util)/);
    expect(text.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(2);
  });
});
