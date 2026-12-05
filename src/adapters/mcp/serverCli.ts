#!/usr/bin/env node
/**
 * `pairs mcp` entry point — standalone MCP server over stdio, bundled to
 * dist/mcp-server.js by esbuild.mjs exactly like dist/cli.js. Wires the same
 * indexer/store/executors the CLI uses (src/adapters/cli/index.ts) to
 * createMcpServer (./server.ts), then keeps the index fresh with the same
 * WatchQueue-based incremental re-index `pairs watch` uses.
 *
 * Never writes anything but MCP protocol frames to stdout — stdio IS the
 * transport, so any stray console.log would corrupt the JSON-RPC stream.
 * All diagnostics go to stderr.
 *
 * Invocation: `pairs mcp [--root <dir>]` (see adapters/cli/index.ts's `mcp`
 * case, which execs this file — kept as a separate bundle/entry point so the
 * MCP SDK doesn't get pulled into the plain CLI bundle).
 */

import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ParserRegistryImpl, fileQuerySource } from '../../core/indexer/parserRegistryImpl';
import { ExtractorImpl } from '../../core/indexer/extractorImpl';
import { IndexerImpl } from '../../core/indexer/codeIndexerImpl';
import { nodeListNamedFiles, nodeListWorkspaceFiles, nodeReadFile, nodeWatchWorkspace } from '../../core/indexer/nodeFsDeps';
import { WatchQueue } from '../../core/indexer/watchQueue';
import { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { nodeSqlDriver } from '../../store/graph/sqliteDriver';
import { createExecutors } from '../../core/tools/executors';
import { collectDiffHunks } from '../../platform/gitDiff';
import { fileChurn } from '../../platform/gitChurn';
import { createMcpServer } from './server';

const MAX_READ_BYTES = 1024 * 1024;

function parseRoot(argv: string[]): string {
  const idx = argv.indexOf('--root');
  if (idx !== -1 && argv[idx + 1]) return path.resolve(argv[idx + 1]!);
  return process.cwd();
}

async function main(): Promise<void> {
  const root = parseRoot(process.argv.slice(2));
  const dbPath = path.join(root, '.pairs', 'index.db');
  const grammarsDir = path.join(__dirname, 'grammars');
  const queriesDir = path.join(__dirname, 'queries');

  await fs.mkdir(path.dirname(dbPath), { recursive: true });

  const store = await SqliteCodeStore.open(dbPath, nodeSqlDriver);
  const parsers = new ParserRegistryImpl(grammarsDir, fileQuerySource(queriesDir));
  const extractor = new ExtractorImpl();
  const indexer = new IndexerImpl({
    store,
    parsers,
    extractor,
    listWorkspaceFiles: nodeListWorkspaceFiles(root),
    readFile: nodeReadFile(root),
    listNamedFiles: nodeListNamedFiles(root),
  });

  process.stderr.write(`[pairs mcp] indexing ${root}…\n`);
  const report = await indexer.fullIndex(root);
  process.stderr.write(`[pairs mcp] indexed ${report.files} files in ${report.elapsedMs} ms.\n`);

  const readSource = (rel: string): string | null => {
    try {
      const abs = path.join(root, rel);
      if (fsSync.statSync(abs).size > MAX_READ_BYTES) return null;
      return fsSync.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  };

  const executors = createExecutors({
    store,
    root,
    readSource,
    collectDiff: (src) => collectDiffHunks(root, src),
    churn: () => fileChurn(root),
  });

  // Keep the index fresh for the lifetime of the MCP server, exactly like
  // `pairs watch` — an agent session can run for a long time and edit files
  // out-of-band (its own tool calls, the user's editor), so a one-shot index
  // at startup would go stale.
  const queue = new WatchQueue({
    indexFile: (p) => indexer.indexFile(p),
    removeFile: (p) => indexer.removeFile(p),
    async onFlushed(changed, removed) {
      await store.checkpoint();
      for (const p of [...changed, ...removed]) process.stderr.write(`[pairs mcp]  ~ ${p}\n`);
    },
    onError: (p, err) => process.stderr.write(`[pairs mcp]  ! ${p}: ${err.message}\n`),
  }, 150, {
    onError: (err) => process.stderr.write(`[pairs mcp] watch flush failed: ${err.message}\n`),
  });
  const stopWatching = nodeWatchWorkspace(root, queue);

  const server = createMcpServer({ executors, name: 'pairs', version: '0.25.0' });
  const transport = new StdioServerTransport();

  const shutdown = async (): Promise<void> => {
    stopWatching();
    await queue.dispose();
    await store.checkpoint();
    store.dispose();
    parsers.dispose();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await server.connect(transport);
  process.stderr.write('[pairs mcp] ready — listening on stdio.\n');
}

main().catch((err) => {
  process.stderr.write(`${(err as Error).stack ?? String(err)}\n`);
  process.exitCode = 1;
});
