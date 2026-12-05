/**
 * Per-file git churn (commits, lines added/deleted, last change) over a recent
 * window, from ONE `git log --numstat` call. Cached by HEAD sha so it only
 * re-runs when HEAD moves. Never throws: a non-git dir or git failure yields
 * an empty map.
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface FileChurn {
  commits: number;
  added: number;
  deleted: number;
  /** Epoch ms of the newest commit touching the file. */
  lastChanged: number;
  /** Distinct authors (only with `withAuthors`; a count, never names/emails). */
  authors?: number;
  /** Share (0..1) of the file's commits by its most active author (only with `withAuthors`). */
  topAuthorShare?: number;
}

export interface ChurnOptions {
  sinceDays?: number;
  /** Cap on commits read (newest first). Default 5000. */
  maxCommits?: number;
  /** Count distinct authors per file. Default false (privacy). */
  withAuthors?: boolean;
  /** Persist/read `.pairs/churn.json`. Default true. */
  persist?: boolean;
}

export type ChurnMap = Map<string, FileChurn>;
export type ChurnFn = (opts?: ChurnOptions) => Promise<ChurnMap>;

const COMMIT_MARK = '\u0001';

/** Resolve a numstat path, handling `a/{old => new}/b` and `old => new` rename forms to the NEW path. */
export function resolveRenamePath(p: string): string {
  const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(p);
  if (brace) return `${brace[1]}${brace[3]}${brace[4]}`.replace(/\/\//g, '/');
  const plain = / => /.exec(p);
  if (plain) return p.slice(plain.index + 4);
  return p;
}

/**
 * Parse `git log --numstat --format=%x01%H%x09%ct%x09%aE` output (author field
 * may be empty). Binary files ('-' counts) count as a commit with 0 lines.
 * Authors are reduced to counts immediately; names/emails are not retained.
 */
export function parseNumstat(out: string, opts: { withAuthors?: boolean } = {}): ChurnMap {
  const map: ChurnMap = new Map();
  const authorCounts = opts.withAuthors ? new Map<string, Map<string, number>>() : null;
  let ts = 0;
  let author = '';
  for (const line of out.split('\n')) {
    if (!line) continue;
    if (line.startsWith(COMMIT_MARK)) {
      const parts = line.slice(1).split('\t');
      ts = (Number(parts[1]) || 0) * 1000;
      author = parts[2] ?? '';
      continue;
    }
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(line);
    if (!m) continue;
    const file = resolveRenamePath(m[3]!);
    let c = map.get(file);
    if (!c) {
      c = { commits: 0, added: 0, deleted: 0, lastChanged: 0 };
      map.set(file, c);
    }
    c.commits++;
    if (m[1] !== '-') c.added += Number(m[1]);
    if (m[2] !== '-') c.deleted += Number(m[2]);
    if (ts > c.lastChanged) c.lastChanged = ts;
    if (authorCounts) {
      let a = authorCounts.get(file);
      if (!a) authorCounts.set(file, (a = new Map()));
      a.set(author, (a.get(author) ?? 0) + 1);
    }
  }
  if (authorCounts) {
    for (const [file, a] of authorCounts) {
      const c = map.get(file)!;
      c.authors = a.size;
      c.topAuthorShare = c.commits ? Math.max(...a.values()) / c.commits : 0;
    }
  }
  return map;
}

const memCache = new Map<string, { head: string; key: string; map: ChurnMap }>();

/** Drop the in-memory cache (tests). */
export function clearChurnCache(): void {
  memCache.clear();
}

async function git(root: string, args: string[], maxBuffer = 64 * 1024 * 1024): Promise<string | null> {
  try {
    const { stdout } = await run('git', args, { cwd: root, maxBuffer, windowsHide: true });
    return stdout;
  } catch {
    return null;
  }
}

function readPersisted(file: string, head: string, key: string): ChurnMap | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { head?: string; key?: string; files?: Record<string, FileChurn> };
    if (j.head !== head || j.key !== key || !j.files) return null;
    return new Map(Object.entries(j.files));
  } catch {
    return null;
  }
}

export async function fileChurn(root: string, opts: ChurnOptions = {}): Promise<ChurnMap> {
  const sinceDays = opts.sinceDays ?? 90;
  const maxCommits = opts.maxCommits ?? 5000;
  const withAuthors = opts.withAuthors ?? false;
  const head = (await git(root, ['rev-parse', 'HEAD']))?.trim();
  if (!head) return new Map();
  const key = `${sinceDays}:${maxCommits}:${withAuthors ? 1 : 0}`;
  const mem = memCache.get(root);
  if (mem && mem.head === head && mem.key === key) return mem.map;
  const persistFile = path.join(root, '.pairs', 'churn.json');
  const persist = opts.persist ?? true;
  if (persist) {
    const hit = readPersisted(persistFile, head, key);
    if (hit) {
      memCache.set(root, { head, key, map: hit });
      return hit;
    }
  }
  const out = await git(root, [
    'log',
    `--since=${sinceDays}.days.ago`,
    `--max-count=${maxCommits}`,
    '--no-merges',
    '--numstat',
    '--no-renames',
    `--format=${COMMIT_MARK}%H%x09%ct%x09${withAuthors ? '%aE' : ''}`,
  ]);
  const map = out ? parseNumstat(out, { withAuthors }) : new Map<string, FileChurn>();
  memCache.set(root, { head, key, map });
  if (persist && out !== null && fs.existsSync(path.join(root, '.pairs'))) {
    try {
      fs.writeFileSync(persistFile, JSON.stringify({ head, key, files: Object.fromEntries(map) }), 'utf8');
    } catch {
      /* best effort */
    }
  }
  return map;
}
