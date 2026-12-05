import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listWorktrees, samePath } from '../../platform/gitWorktrees';
import type { Scene } from './capture';
import { monitorWorktrees, type WorktreeMonitor } from './worktrees';

const dirs: string[] = [];
let monitor: WorktreeMonitor | undefined;
afterEach(async () => {
  await monitor?.dispose();
  monitor = undefined;
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

function repository() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-wt-')));
  dirs.push(base);
  const root = path.join(base, 'repo');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/a.ts'), 'export function a() {}\n');
  fs.writeFileSync(path.join(root, '.gitignore'), '.pairs/\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]): void => void execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { env, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'first');
  const add = (name: string): string => {
    git('worktree', 'add', '-q', '-b', name, path.join(base, name));
    return path.join(base, name);
  };
  return { base, root, git, add };
}

async function until<T>(what: string, probe: () => T | undefined | false): Promise<T> {
  const end = Date.now() + 20_000;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('git worktrees', () => {
  it('keeps names unique when a linked checkout folder is called "main"', () => {
    const { root, base, git } = repository();
    git('worktree', 'add', '-q', '-b', 'other', path.join(base, 'main'));
    const names = listWorktrees(root).map((w) => w.name);
    expect(new Set(names).size).toBe(2);
    expect(names[0]).toBe('main');
  });

  it('lists every checkout with its branch, from any of them', () => {
    const { root, add, git } = repository();
    const feature = add('feature');
    for (const from of [root, feature]) {
      expect(listWorktrees(from).map((w) => [w.name, w.branch, w.main, w.ready])).toEqual([
        ['main', 'main', true, true],
        ['feature', 'feature', false, true],
      ]);
    }
    git('worktree', 'remove', feature);
    expect(listWorktrees(root)).toHaveLength(1);
  });

  it('ignores metadata pointing at a folder that does not point back', () => {
    const { base, root } = repository();
    const other = path.join(base, 'other');
    fs.mkdirSync(other);
    const meta = path.join(root, '.git/worktrees/evil');
    fs.mkdirSync(meta, { recursive: true });
    fs.writeFileSync(path.join(meta, 'gitdir'), `${path.join(other, '.git')}\n`);
    fs.writeFileSync(path.join(meta, 'HEAD'), 'ref: refs/heads/evil\n');
    expect(listWorktrees(root).map((w) => w.name)).toEqual(['main']);
    expect(samePath(root, `${root}/.`)).toBe(true);
  });

  it('is empty outside git', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-nogit-'));
    dirs.push(dir);
    expect(listWorktrees(dir)).toEqual([]);
  });
});

describe('worktree monitor', () => {
  it('finds new worktrees, follows their changes, honours the limit and cleans up', { timeout: 60_000 }, async () => {
    const { base, root, add, git } = repository();
    const pairsDir = path.join(root, '.pairs');
    const scenes: { tree: string; scene: Scene }[] = [];
    const warnings: string[] = [];
    let limit = 1;
    monitor = monitorWorktrees({
      folders: [{ root, pairsDir }],
      grammarsDir: path.join(__dirname, '../../../dist/grammars'),
      queriesDir: path.join(__dirname, '../indexer/queries'),
      limit: () => limit,
      scene: (tree, scene) => scenes.push({ tree: tree.name, scene }),
      changed: () => undefined,
      warn: (m) => warnings.push(m),
      pollMs: 100,
      quietMs: 100,
    });
    await monitor.poll();
    expect(monitor.trees()).toEqual([]);

    const one = add('one');
    const tree = await until('the new worktree', () => monitor!.trees().find((t) => t.name === 'one' && t.ready));
    expect(tree.branch).toBe('one');
    expect(fs.existsSync(path.join(one, '.pairs'))).toBe(false);

    fs.writeFileSync(path.join(one, 'src/a.ts'), 'export function a() {}\nexport function added() {}\n');
    await until('its change', () => scenes.find((s) => s.tree === 'one' && s.scene.nodes.some((n) => n.name === 'added')));
    expect((await tree.tracker.net('reviewed'))!.nodes.map((n) => n.name)).toContain('added');

    // The only slot is taken by a worktree with activity: the next one is reported, not watched.
    add('two');
    await until('the skipped worktree', () => monitor!.skipped().includes('two'));
    limit = 2;
    await until('both', () => monitor!.trees().filter((t) => t.ready).length === 2);

    const before = scenes.length;
    git('worktree', 'remove', '--force', one);
    await until('removal', () => !monitor!.trees().some((t) => t.name === 'one'));
    expect(scenes.slice(before).filter((s) => s.tree === 'one')).toEqual([]);
    expect(fs.existsSync(path.join(pairsDir, 'worktrees/one'))).toBe(false);

    await monitor.dispose();
    expect(fs.existsSync(path.join(pairsDir, 'worktrees/two'))).toBe(false);
    expect(fs.existsSync(path.join(base, 'two/src/a.ts'))).toBe(true);
    expect(warnings).toEqual([]);
  });
});
