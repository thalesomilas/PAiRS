import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearChurnCache, fileChurn, parseNumstat, resolveRenamePath } from './gitChurn';

const M = '\u0001';

describe('parseNumstat', () => {
  const out = [
    `${M}aaa\t2000\tx@y.z`,
    '3\t1\tsrc/a.ts',
    '-\t-\tassets/logo.png',
    '',
    `${M}bbb\t1000\tq@y.z`,
    '5\t0\tsrc/a.ts',
    '0\t2\tsrc/{old => new}/b.ts',
    '1\t1\told.ts => newname.ts',
  ].join('\n');

  it('aggregates commits/lines/lastChanged, handles binary and renames', () => {
    const m = parseNumstat(out);
    expect(m.get('src/a.ts')).toEqual({ commits: 2, added: 8, deleted: 1, lastChanged: 2_000_000 });
    expect(m.get('assets/logo.png')).toMatchObject({ commits: 1, added: 0, deleted: 0 });
    expect(m.get('src/new/b.ts')?.deleted).toBe(2);
    expect(m.has('newname.ts')).toBe(true);
  });

  it('stores only author counts, never identities', () => {
    const m = parseNumstat(out, { withAuthors: true });
    expect(m.get('src/a.ts')).toMatchObject({ authors: 2, topAuthorShare: 0.5 });
    expect(JSON.stringify([...m])).not.toContain('@');
  });

  it('resolveRenamePath', () => {
    expect(resolveRenamePath('a/{b => c}/d.ts')).toBe('a/c/d.ts');
    expect(resolveRenamePath('{ => x}/f.ts')).toBe('x/f.ts');
    expect(resolveRenamePath('plain.ts')).toBe('plain.ts');
  });
});

describe('fileChurn', () => {
  const dirs: string[] = [];
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-churn-'));
    dirs.push(d);
    return d;
  };
  const git = (cwd: string, ...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe' });
  afterEach(() => {
    clearChurnCache();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('returns empty for a non-git directory', async () => {
    expect((await fileChurn(tmp())).size).toBe(0);
  });

  it('reads a real repo and invalidates the cache when HEAD moves', async () => {
    const d = tmp();
    git(d, 'init', '-q');
    fs.mkdirSync(path.join(d, '.pairs'));
    fs.writeFileSync(path.join(d, 'a.ts'), 'one\ntwo\n');
    git(d, 'add', '.');
    git(d, 'commit', '-qm', 'c1');
    const first = await fileChurn(d);
    expect(first.get('a.ts')).toMatchObject({ commits: 1, added: 2 });
    expect(await fileChurn(d)).toBe(first); // memory cache
    expect(fs.existsSync(path.join(d, '.pairs', 'churn.json'))).toBe(true);
    clearChurnCache();
    expect((await fileChurn(d)).get('a.ts')).toMatchObject({ commits: 1 }); // from disk
    fs.appendFileSync(path.join(d, 'a.ts'), 'three\n');
    git(d, 'commit', '-qam', 'c2');
    const second = await fileChurn(d);
    expect(second).not.toBe(first);
    expect(second.get('a.ts')).toMatchObject({ commits: 2, added: 3 });
  });
});
