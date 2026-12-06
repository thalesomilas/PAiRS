import { describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import { COVERED_AT, STEP_WEIGHT, parseCoverageArgs, renderCoverage, staticCoverage } from './coverage';

const files = {
  'src/a/svc.ts': `import { mid } from './mid';\nexport function top() { return mid(); }\nexport function direct() { return 1; }\n`,
  'src/a/mid.ts': `import { leaf } from './leaf';\nexport function mid() { return leaf(); }\n`,
  'src/a/leaf.ts': `import { deep } from './deep';\nexport function leaf() { return deep(); }\n`,
  'src/a/deep.ts': `export function deep() { return 1; }\n`,
  'src/b/lonely.ts': `export function lonely() { return 2; }\n`,
  'src/b/svc.test.ts': `import { top, direct } from '../a/svc';\nexport function t() { top(); direct(); }\n`,
};

describe('staticCoverage', () => {
  it('scores confidence along the call path and never counts doubt as covered', async () => {
    const { store } = await indexProject(files);
    const r = await staticCoverage(store, { limit: 100 });
    const by = new Map(r.symbols.map((s) => [s.name, s]));
    expect(by.has('t')).toBe(false);
    expect(by.get('top')).toMatchObject({ reach: 'covered', depth: 1, confidence: 0.97, steps: ['call'] });
    expect(by.get('top')!.path).toEqual(['t', 'top']);
    expect(by.get('direct')!.reach).toBe('covered');
    expect(by.get('mid')).toMatchObject({ reach: 'covered', depth: 2, confidence: 0.94, path: ['t', 'top', 'mid'] });
    expect(by.get('leaf')).toMatchObject({ reach: 'covered', depth: 3, confidence: 0.91 });
    // Four calls deep the chance drops under COVERED_AT: reported as uncertain, not covered.
    expect(by.get('deep')).toMatchObject({ reach: 'uncertain', depth: 4, confidence: 0.89 });
    expect(by.get('lonely')).toMatchObject({ reach: 'none', depth: null, confidence: 0, path: [] });
    expect(r.basis).toBe('static');
    expect(r.coveredAt).toBe(COVERED_AT);
    expect(r.totals).toMatchObject({ total: 6, covered: 4, uncertain: 1, none: 1, expected: 5 });
    expect(r.symbols[0]!.name).toBe('lonely');
    expect(r.symbols[1]!.name).toBe('deep');
    expect(r.modules[0]!.module).toBe('src/b');
    expect(r.modules[0]!.coveredRatio).toBe(0);
    expect(r.truncated).toBe(false);
  });

  it('respects maxDepth, pathPrefix, status, limit', async () => {
    const { store } = await indexProject(files);
    const r = await staticCoverage(store, { maxDepth: 2 });
    expect(r.symbols.find((s) => s.name === 'leaf')!.reach).toBe('none');
    expect(r.symbols.find((s) => s.name === 'mid')!.reach).toBe('covered');
    const p = await staticCoverage(store, { pathPrefix: 'src/b' });
    expect(p.totals.total).toBe(1);
    const n = await staticCoverage(store, { status: ['none'], limit: 1 });
    expect(n.symbols.every((s) => s.reach === 'none')).toBe(true);
    const l = await staticCoverage(store, { limit: 2 });
    expect(l.symbols).toHaveLength(2);
    expect(l.truncated).toBe(true);
  });

  it('a name-only (fuzzy) test call is uncertain, never covered', async () => {
    const { store } = await indexProject({
      'src/x.ts': `export class A { run() { return 1; } }\n`,
      'src/y.test.ts': `export function t(o: any) { o.run(); }\n`,
    });
    const r = await staticCoverage(store);
    expect(r.symbols.find((s) => s.name === 'run')).toMatchObject({ reach: 'uncertain', confidence: 0.5, steps: ['fuzzy'] });
    expect(renderCoverage(r)).toMatch(/run — confidence 50%, 0 callers, via t → run, called by name only \(unverified\)/);
  });

  it('nested functions get a discounted parent reach; interface signatures are skipped', async () => {
    const { store } = await indexProject({
      'src/n/run.ts': `export interface Opts { warn(m: string): void }\nexport function outer() { function inner() { return 1; } return [1].map(inner); }\nexport function other() { function hidden() { return 2; } return hidden; }\n`,
      'src/n/run.test.ts': `import { outer } from './run';\nexport function t() { outer(); }\n`,
    });
    const by = new Map((await staticCoverage(store, { limit: 100 })).symbols.map((s) => [s.name, s]));
    expect(by.has('warn')).toBe(false);
    expect(by.get('inner')).toMatchObject({ reach: 'uncertain', depth: 1, confidence: 0.87, steps: ['call', 'nested'] });
    expect(by.get('hidden')!.reach).toBe('none');
  });

  it('follows calls through an interface to implementations, split over them', async () => {
    const { store } = await indexProject({
      'src/d/api.ts': `export interface Store { get(): number }\nexport function use(s: Store) { return s.get(); }\n`,
      'src/d/impl.ts': `import { Store } from './api';\nexport class Mem implements Store { get() { return 1; } }\n`,
      'src/d/api.test.ts': `import { use } from './api';\nexport function t() { use({ get: () => 1 }); }\n`,
    });
    const by = new Map((await staticCoverage(store, { limit: 100 })).symbols.map((s) => [s.qualified, s]));
    expect(by.get('Mem.get')).toMatchObject({ reach: 'uncertain', depth: 2, confidence: 0.89, steps: ['call', 'call', 'dispatch'] });
    expect(STEP_WEIGHT.dispatch(2)).toBeCloseTo(STEP_WEIGHT.dispatch(1) / 2);
  });

  it('renders basis first, with confidence and path', async () => {
    const { store } = await indexProject(files);
    const text = renderCoverage(await staticCoverage(store));
    expect(text.split('\n')[0]).toMatch(/^Test coverage — static estimate .*"covered" needs 90% or more.*does not mean every line ran/);
    expect(text).toMatch(/6 functions · 67% covered \(4 covered, 1 uncertain, 1 not reached\) · expected really run ≈ 5 of 6/);
    expect(text).toMatch(/Not reached by any test \(1\):\n  src\/b\/lonely\.ts:1 lonely — exported, 0 callers/);
    expect(text).toMatch(/Uncertain — .*\(1\):\n  src\/a\/deep\.ts:1 deep — confidence 89%, exported, 1 caller, via t → … → leaf → deep/);
    expect(text).toMatch(/mid — confidence 94%, exported, 1 caller, via t → top → mid/);
    expect(renderCoverage(await staticCoverage(store, { pathPrefix: 'src/a', limit: 1 }))).toMatch(/Scope: src\/a · 5 functions[\s\S]*… 4 more/);
  });

  it('constructors run when their class is instantiated', async () => {
    const { store } = await indexProject({
      'src/c/box.ts': `export class Box { constructor(public v: number) {} size() { return this.v; } }\n`,
      'src/c/box.test.ts': `import { Box } from './box';\nexport function t() { return new Box(1); }\n`,
    });
    const by = new Map((await staticCoverage(store, { limit: 100 })).symbols.map((s) => [s.qualified, s]));
    expect(by.get('Box.constructor')).toMatchObject({ reach: 'covered', confidence: 0.97, steps: ['call', 'ctor'] });
    expect(by.get('Box.size')!.reach).toBe('none');
  });

  it('functions passed as values are discounted; host entry points are not counted as untested', async () => {
    const { store } = await indexProject({
      'src/v/sort.ts': `function bySize(a: number, b: number) { return a - b; }\nexport function sorted(xs: number[]) { return xs.sort(bySize); }\nexport function unused() { return 0; }\nexport function activate() { return 1; }\n`,
      'src/v/sort.test.ts': `import { sorted } from './sort';\nexport function t() { sorted([2, 1]); }\n`,
    });
    const r = await staticCoverage(store, { limit: 100 });
    const by = new Map(r.symbols.map((s) => [s.name, s]));
    expect(by.get('bySize')).toMatchObject({ reach: 'uncertain', depth: 2, confidence: 0.82, steps: ['call', 'value'] });
    expect(by.get('unused')!.reach).toBe('none');
    expect(by.get('activate')!.reach).toBe('entry');
    expect(r.totals).toMatchObject({ total: 4, covered: 1, uncertain: 1, none: 1, entry: 1 });
    expect(r.totals.coveredRatio).toBeCloseTo(1 / 3);
  });

  it('treats a file importing a test framework as test code, wherever it lives', async () => {
    const { store } = await indexProject({
      'src/h/math.ts': `export function add(a: number, b: number) { return a + b; }\nexport function sub(a: number, b: number) { return a - b; }\n`,
      'src/h/math.check.ts': `import { expect } from 'vitest';\nimport { add } from './math';\nexport function checkAdd() { expect(add(1, 2)).toBe(3); }\n`,
    });
    const by = new Map((await staticCoverage(store, { limit: 100 })).symbols.map((s) => [s.name, s]));
    expect(by.has('checkAdd')).toBe(false);
    expect(by.get('add')!.reach).toBe('covered');
    expect(by.get('sub')!.reach).toBe('none');
  });

  it('parses CLI flags', () => {
    expect(parseCoverageArgs(['src/x', '--status', 'none,uncertain', '--exported-only', '--depth=3'])).toEqual({
      limit: 15, pathPrefix: 'src/x', status: ['none', 'uncertain'], exportedOnly: true, maxDepth: 3,
    });
    expect(parseCoverageArgs(['--status', 'direct'])).toMatch(/--status takes covered, uncertain, none, entry/);
    expect(parseCoverageArgs(['--include-fuzzy'])).toMatch(/Unknown flag/);
    expect(parseCoverageArgs(['a', 'b'])).toMatch(/one path/);
  });
});
