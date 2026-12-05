/**
 * NamedFile rows must follow the files they describe: an incremental delete
 * (watcher / removeFile) drops the row immediately, and a full index prunes
 * rows whose files are gone. Uses a real SQLite store and a real temp tree;
 * parsers/extractor are inert because only non-source files are involved.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IndexerImpl } from './codeIndexerImpl';
import { nodeListNamedFiles, nodeListWorkspaceFiles, nodeReadFile } from './nodeFsDeps';
import type { Extractor } from './extractors';
import type { ParserRegistry } from './parserRegistry';
import { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { nodeSqlDriver } from '../../store/graph/sqliteDriver';

const inertParsers: ParserRegistry = {
  async init() {},
  async load() {
    throw new Error('no source files expected');
  },
  loadedLangs() {
    return [];
  },
  dispose() {},
};

const inertExtractor = {
  extract() {
    throw new Error('no source files expected');
  },
} as unknown as Extractor;

async function setup(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-namedfile-rm-'));
  const ws = path.join(root, 'ws');
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
    fs.writeFileSync(path.join(ws, rel), body);
  }
  const store = await SqliteCodeStore.open(path.join(root, 'index.db'), nodeSqlDriver);
  const indexer = new IndexerImpl({
    store,
    parsers: inertParsers,
    extractor: inertExtractor,
    listWorkspaceFiles: nodeListWorkspaceFiles(ws),
    readFile: nodeReadFile(ws),
    listNamedFiles: nodeListNamedFiles(ws),
  });
  return { ws, store, indexer };
}

describe('NamedFile row lifecycle', () => {
  it('removeFile (incremental delete) drops the NamedFile row', async () => {
    const { ws, store, indexer } = await setup({ 'README.md': '# hi\n', 'notes.txt': 'x\n' });
    await indexer.fullIndex(ws);
    expect((await store.listNamedFiles()).map((f) => f.path)).toEqual(['README.md', 'notes.txt']);

    fs.rmSync(path.join(ws, 'README.md'));
    await indexer.removeFile('README.md');

    expect((await store.listNamedFiles()).map((f) => f.path)).toEqual(['notes.txt']);
  });

  it('a full index prunes NamedFile rows whose files were deleted', async () => {
    const { ws, store, indexer } = await setup({ 'README.md': '# hi\n', 'notes.txt': 'x\n' });
    await indexer.fullIndex(ws);

    fs.rmSync(path.join(ws, 'notes.txt'));
    await indexer.fullIndex(ws);

    expect((await store.listNamedFiles()).map((f) => f.path)).toEqual(['README.md']);
  });
});
