/**
 * Watches the other checkouts of the repositories that are open, so changes an
 * agent makes in its own git worktree can be followed without adding folders to
 * the window. Each gets its own index under the opening folder's `.pairs/`;
 * nothing is written into the worktree itself.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { listWorktrees, samePath, type Worktree } from '../../platform/gitWorktrees';
import { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { nodeSqlDriver } from '../../store/graph/sqliteDriver';
import type { CodeStore } from '../../store/graph/codeStore';
import { IndexerImpl } from '../indexer/codeIndexerImpl';
import { ExtractorImpl } from '../indexer/extractorImpl';
import { nodeListWorkspaceFiles, nodeReadFile, nodeStatFile, nodeWatchWorkspace } from '../indexer/nodeFsDeps';
import { fileQuerySource, ParserRegistryImpl } from '../indexer/parserRegistryImpl';
import { WatchQueue } from '../indexer/watchQueue';
import { ChangeTracker, type ReadSource, type Scene } from './capture';
import { liveChannel } from './channel';

const MAX_SOURCE_BYTES = 1024 * 1024;
const POLL_MS = 3000;

export const sourceReader =
  (root: string): ReadSource =>
  (file) => {
    try {
      const abs = path.join(root, file);
      return fs.statSync(abs).size > MAX_SOURCE_BYTES ? null : fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  };

export interface WatchedTree {
  root: string;
  name: string;
  branch: string;
  main: boolean;
  store: CodeStore;
  tracker: ChangeTracker;
  /** Index of the opening folder this one hangs off. */
  owner: number;
  /** A change has been seen here. */
  active: boolean;
  /** Indexed and watched: changes from now on are seen. */
  ready: boolean;
  dispose(): Promise<void>;
}

export interface MonitorOptions {
  folders: readonly { root: string; pairsDir: string }[];
  grammarsDir: string;
  queriesDir: string;
  limit: () => number;
  scene(tree: WatchedTree, scene: Scene): void;
  /** The list of trees, or the state of one, changed. */
  changed(): void;
  warn(message: string): void;
  pollMs?: number;
  quietMs?: number;
}

export interface WorktreeMonitor {
  trees(): WatchedTree[];
  /** Checkouts left out because of the limit. */
  skipped(): string[];
  poll(): Promise<void>;
  dispose(): Promise<void>;
}

export function monitorWorktrees(opts: MonitorOptions): WorktreeMonitor {
  const open = new Map<string, WatchedTree>();
  const failed = new Set<string>();
  const known = new Set<string>();
  let first = true;
  let skipped: string[] = [];
  let disposed = false;
  let running: Promise<void> = Promise.resolve();

  const dbDir = (owner: number, name: string): string => path.join(opts.folders[owner]!.pairsDir, 'worktrees', name);

  async function watch(wt: Worktree, owner: number): Promise<WatchedTree> {
    const dir = dbDir(owner, wt.name);
    // A leftover from an earlier window is rebuilt: it may be arbitrarily stale.
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const dbPath = path.join(dir, 'index.db');
    const seed = path.join(opts.folders[owner]!.pairsDir, 'index.db');
    try {
      if (fs.existsSync(seed)) SqliteCodeStore.snapshot(seed, dbPath, nodeSqlDriver);
    } catch {
      for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true });
    }
    const store = await SqliteCodeStore.open(dbPath, nodeSqlDriver);
    const parsers = new ParserRegistryImpl(opts.grammarsDir, fileQuerySource(opts.queriesDir));
    const indexer = new IndexerImpl({
      store,
      parsers,
      extractor: new ExtractorImpl(),
      listWorkspaceFiles: nodeListWorkspaceFiles(wt.root),
      readFile: nodeReadFile(wt.root),
      statFile: nodeStatFile(wt.root),
    });
    const tracker = new ChangeTracker(store, sourceReader(wt.root));
    const there = (): boolean => fs.existsSync(path.join(wt.root, '.git'));
    let closed = false;
    let ready: Promise<void> = Promise.resolve();
    const tree: WatchedTree = {
      root: wt.root,
      name: wt.name,
      branch: wt.branch,
      main: wt.main,
      store,
      tracker,
      owner,
      active: false,
      ready: false,
      dispose: async () => {
        if (closed) return;
        closed = true;
        stop();
        await ready.catch(() => undefined);
        // Flushes pending work (indexFile/removeFile no-op once closed) and waits for the chain.
        await queue.dispose();
        channel.dispose();
        store.dispose();
        parsers.dispose();
      },
    };
    const channel = liveChannel(
      tracker,
      {
        // A worktree being deleted would otherwise be told as "everything removed".
        scene: (s) => {
          if (closed || !there()) return;
          tree.active = true;
          opts.scene(tree, s);
        },
        settled: () => {
          if (!closed) opts.changed();
        },
        error: (err) => opts.warn(`worktree ${wt.name}: ${(err as Error).message}`),
        enabled: () => !closed && there(),
      },
      opts.quietMs
    );
    const queue = new WatchQueue({
      onFlushStart: async (changed, removed) => {
        await ready;
        await channel.begin([...changed, ...removed]);
      },
      indexFile: async (p) => {
        await ready;
        if (!closed) await indexer.indexFile(p);
      },
      removeFile: async (p) => {
        await ready;
        if (!closed && there()) await indexer.removeFile(p);
      },
      onFlushed: () => channel.flushed(),
      onError: (p, err) => opts.warn(`worktree ${wt.name}: ${p}: ${err.message}`),
    }, 150, {
      onError: (err) => opts.warn(`worktree ${wt.name}: watch flush failed: ${err.message}`),
    });
    // Watching starts before indexing, so nothing written meanwhile is lost.
    const stop = nodeWatchWorkspace(wt.root, { changed: (p) => queue.changed(p), deleted: (p) => queue.deleted(p) });
    ready = (async () => {
      await indexer.fullIndex(wt.root);
      await tracker.seed();
    })();
    void ready.then(
      () => {
        tree.ready = true;
        if (!closed) opts.changed();
      },
      (err: unknown) => opts.warn(`worktree ${wt.name} could not be indexed: ${(err as Error).message}`)
    );
    return tree;
  }

  async function close(tree: WatchedTree): Promise<void> {
    open.delete(tree.root);
    await tree.dispose();
    fs.rmSync(dbDir(tree.owner, tree.name), { recursive: true, force: true });
  }

  async function pass(): Promise<void> {
    if (disposed) return;
    const found = new Map<string, { wt: Worktree; owner: number }>();
    opts.folders.forEach((f, owner) => {
      for (const wt of listWorktrees(f.root)) {
        if (!found.has(wt.root) && !opts.folders.some((o) => samePath(o.root, wt.root))) found.set(wt.root, { wt, owner });
      }
    });
    let different = false;
    for (const tree of [...open.values()]) {
      const now = found.get(tree.root);
      if (!now) {
        await close(tree);
        different = true;
      } else if (now.wt.branch !== tree.branch) {
        tree.branch = now.wt.branch;
        different = true;
      }
    }
    const limit = Math.max(0, opts.limit());
    while (open.size > limit) {
      await close([...open.values()].pop()!);
      different = true;
    }
    const waiting = [...found.values()].filter((c) => !open.has(c.wt.root) && c.wt.ready && !failed.has(c.wt.root)).sort((a, b) => b.wt.activity - a.wt.activity);
    const left: string[] = [];
    for (const { wt, owner } of waiting) {
      if (open.size >= limit) {
        // A worktree that just appeared may take the place of one nothing has happened in.
        const idle = !first && !known.has(wt.root) ? [...open.values()].find((t) => t.ready && !t.active) : undefined;
        if (!idle) {
          left.push(wt.name);
          continue;
        }
        await close(idle);
      }
      try {
        const tree = await watch(wt, owner);
        if (disposed) {
          await tree.dispose();
          return;
        }
        open.set(wt.root, tree);
        different = true;
      } catch (err) {
        failed.add(wt.root);
        opts.warn(`worktree ${wt.name} could not be watched: ${(err as Error).message}`);
      }
    }
    // Only checkouts that were complete count as seen: one still being added is new later.
    for (const { wt } of found.values()) if (wt.ready) known.add(wt.root);
    first = false;
    if (left.join() !== skipped.join()) different = true;
    skipped = left;
    if (different) opts.changed();
  }

  const poll = (): Promise<void> => {
    running = running.then(pass).catch((err: unknown) => opts.warn(`worktrees: ${(err as Error).message}`));
    return running;
  };
  const timer = setInterval(() => void poll(), opts.pollMs ?? POLL_MS);
  timer.unref?.();
  void poll();

  return {
    trees: () => [...open.values()],
    skipped: () => skipped,
    poll,
    dispose: async () => {
      disposed = true;
      clearInterval(timer);
      await running;
      // The indexes are rebuilt next time, so nothing is left behind.
      await Promise.all([...open.values()].map(close));
    },
  };
}
