import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { ExtractorImpl } from '../indexer/extractorImpl';
import { IndexerImpl } from '../indexer/codeIndexerImpl';
import { nodeListWorkspaceFiles, nodeReadFile } from '../indexer/nodeFsDeps';
import { fileQuerySource, ParserRegistryImpl } from '../indexer/parserRegistryImpl';
import { ChangeTracker } from './capture';
import { digest } from './rank';

const PLAIN = 'export class Config {\n  value = 1;\n  get(): number {\n    return this.value;\n  }\n}\n';
const SINGLE = 'export class Config {\n  private static one: Config = new Config();\n  static instance(): Config {\n    return Config.one;\n  }\n  value = 1;\n}\n';

let store: SqliteCodeStore | undefined;
afterEach(() => store?.dispose());

async function setup(initial: string) {
  const p = await indexProject({ 'src/config.ts': initial });
  store = p.store;
  const indexer = new IndexerImpl({
    store: p.store,
    parsers: new ParserRegistryImpl(path.join(__dirname, '../../../dist/grammars'), fileQuerySource(path.join(__dirname, '../indexer/queries'))),
    extractor: new ExtractorImpl(),
    listWorkspaceFiles: nodeListWorkspaceFiles(p.root),
    readFile: nodeReadFile(p.root),
  });
  const read = (f: string): string | null => {
    try {
      return fs.readFileSync(path.join(p.root, f), 'utf8');
    } catch {
      return null;
    }
  };
  const tracker = new ChangeTracker(p.store, read, () => 1000);
  await tracker.seed();
  const save = async (text: string): Promise<void> => {
    fs.writeFileSync(path.join(p.root, 'src/config.ts'), text);
    await tracker.begin(['src/config.ts']);
    await indexer.indexFile('src/config.ts');
    await tracker.end();
  };
  return { tracker, save };
}

describe('design pattern changes in the net view', () => {
  it('reports a gained pattern', async () => {
    const { tracker, save } = await setup(PLAIN);
    await save(SINGLE);
    const net = (await tracker.net('session'))!;
    const cfg = net.nodes.find((n) => n.name === 'Config')!;
    expect(cfg.patterns).toEqual({ gained: ['Singleton'], lost: [] });
    const reasons = digest(net).map((i) => i.reason);
    expect(reasons.some((r) => r.includes('likely now a Singleton'))).toBe(true);
  });

  it('reports a lost pattern', async () => {
    const { tracker, save } = await setup(SINGLE);
    await save(PLAIN);
    const net = (await tracker.net('session'))!;
    expect(net.nodes.find((n) => n.name === 'Config')!.patterns).toEqual({ gained: [], lost: ['Singleton'] });
    expect(digest(net).some((i) => i.reason.includes('no longer looks like a Singleton'))).toBe(true);
  });
});
