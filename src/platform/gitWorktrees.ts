/**
 * The checkouts of a repository, read straight from its git metadata: the
 * information of `git worktree list` without running git, which would honour
 * repository-local configuration that can execute commands.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { gitWorktreeInfo, resolveGitPath } from './workspaceRoot';

export interface Worktree {
  root: string;
  /** Unique within the repository. */
  name: string;
  /** Branch name, or the short commit id when detached. */
  branch: string;
  main: boolean;
  /** Checked out completely; false while `git worktree add` is still writing. */
  ready: boolean;
  /** When git last touched this checkout. */
  activity: number;
}

function read(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

function mtime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function describe(root: string, gitdir: string, name: string, main: boolean): Worktree {
  const head = read(path.join(gitdir, 'HEAD')) ?? '';
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  return {
    root,
    name,
    branch: ref ? ref[1]! : head.slice(0, 8) || 'unknown',
    main,
    ready: fs.existsSync(path.join(gitdir, 'index')) && !fs.existsSync(path.join(gitdir, 'index.lock')),
    activity: Math.max(mtime(path.join(gitdir, 'index')), mtime(path.join(gitdir, 'HEAD'))),
  };
}

/** Every checkout of the repository `root` belongs to, `root` included; empty outside git. */
export function listWorktrees(root: string): Worktree[] {
  const info = gitWorktreeInfo(root);
  if (!info.mainRoot) return [];
  const common = path.join(info.mainRoot, '.git');
  const out: Worktree[] = [];
  if (fs.existsSync(path.join(common, 'HEAD'))) out.push(describe(info.mainRoot, common, 'main', true));
  const dir = path.join(common, 'worktrees');
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  const taken = new Set(out.map((w) => w.name));
  for (const dirName of names) {
    const name = dirName;
    const gitdir = path.join(dir, name);
    const pointer = read(path.join(gitdir, 'gitdir'));
    if (!pointer) continue;
    const dotGit = resolveGitPath(gitdir, pointer);
    const wt = path.dirname(dotGit);
    // Only a checkout that points back here: metadata alone must not make PAiRS read an arbitrary folder.
    const back = /^gitdir:\s*(.+)$/m.exec(read(dotGit) ?? '');
    if (!back || !samePath(resolveGitPath(wt, back[1]!.trim()), gitdir)) continue;
    // `name` keys the per-worktree index directory: a checkout folder called "main" must not share the main checkout's.
    let unique = name;
    for (let i = 2; taken.has(unique); i++) unique = `${name}-${i}`;
    taken.add(unique);
    out.push(describe(wt, gitdir, unique, false));
  }
  return out;
}

export function samePath(a: string, b: string): boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}
