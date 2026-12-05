import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { relationGraph } from './relationGraph';
import { relationsHtml } from './relationGraphHtml';

describe('relationGraph owner context', () => {
  let st: SqliteCodeStore;
  beforeAll(async () => {
    ({ store: st } = await indexProject({
      'src/a.ts': [
        'export interface Named { label(): string }',
        'export class Base {}',
        'export class Impl extends Base implements Named {',
        '  label(): string { return "x"; }',
        '}',
        '',
      ].join('\n'),
    }));
  });
  afterAll(() => st.dispose());

  it("gives a member its enclosing type and that type's bases", async () => {
    const hit = await st.lookup('label');
    const all = Array.isArray(hit) ? hit : hit.candidates;
    const m = all.find((s) => s.qualified.includes('Impl'))!;
    const g = await relationGraph(st, m, { depth: 1 });
    expect(g.owner?.name).toBe('Impl');
    expect(g.owner?.bases.map((b) => `${b.rel}:${b.name}`).sort()).toEqual(['extends:Base', 'implements:Named']);
  });

  it('has no owner for a type itself', async () => {
    const hit = await st.lookup('Impl');
    const t = (Array.isArray(hit) ? hit : hit.candidates)[0]!;
    expect((await relationGraph(st, t, { depth: 1 })).owner).toBeUndefined();
  });

  it('the window html has the context bar', () => {
    expect(relationsHtml('n', 'csp')).toContain('id="ctx"');
  });
});
