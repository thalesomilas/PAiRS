import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { callerCounts, usesTitle } from './callerCounts';
import { callGraphMermaid, moduleMapMermaid } from './mermaidExport';
import { moduleMap } from './moduleMap';
import { relationGraph } from './relationGraph';

describe('caller counts and diagram export', () => {
  let store: SqliteCodeStore;
  beforeAll(async () => {
    ({ store } = await indexProject({
      'src/base.ts': 'export class Base {}\nexport function help() {}\n',
      'src/a.ts': "import { Base, help } from './base';\nexport class Child extends Base {}\nexport function one() { help(); help(); }\nexport function two() { help(); }\n",
    }));
  });
  afterAll(() => store.dispose());

  it('counts distinct callers and subtypes', async () => {
    const uses = await callerCounts(store, 'src/base.ts');
    expect(uses.map((u) => `${u.name}: ${usesTitle(u)}`)).toEqual(['Base: 1 subtype', 'help: 2 callers']);
  });

  it('writes Mermaid for a call graph and the module map', async () => {
    const help = (await store.outline('src/base.ts')).find((s) => s.name === 'help')!;
    const graph = callGraphMermaid(await relationGraph(store, help, { depth: 1 }));
    expect(graph).toMatch(/^flowchart LR/);
    expect(graph).toContain('"help"');
    expect(graph).toContain('"one"');
    expect(moduleMapMermaid(await moduleMap(store))).toContain('subgraph');
  });
});
