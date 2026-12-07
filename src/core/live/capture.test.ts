import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { ExtractorImpl } from '../indexer/extractorImpl';
import { IndexerImpl } from '../indexer/codeIndexerImpl';
import { nodeListWorkspaceFiles, nodeReadFile } from '../indexer/nodeFsDeps';
import { fileQuerySource, ParserRegistryImpl } from '../indexer/parserRegistryImpl';
import { ChangeTracker, firstSentence, type Scene } from './capture';
import { narrate } from './narrate';

const BASE = {
  'src/base.ts': 'export class Base {}\nexport function help() {\n  return 1;\n}\nexport function old() {\n  return 2;\n}\n',
  'src/a.ts': "import { old } from './base';\n/** Runs the thing. More detail. */\nexport function run() {\n  return old();\n}\n",
};

let store: SqliteCodeStore | undefined;
afterEach(() => store?.dispose());

async function setup(extra: Record<string, string> = {}) {
  const p = await indexProject({ ...BASE, ...extra });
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
  /** Write (or delete, with null) files and run them through one burst. */
  const save = async (files: Record<string, string | null>): Promise<Scene | null> => {
    for (const [f, text] of Object.entries(files)) {
      if (text === null) fs.rmSync(path.join(p.root, f));
      else fs.writeFileSync(path.join(p.root, f), text);
    }
    await tracker.begin(Object.keys(files));
    for (const [f, text] of Object.entries(files)) await (text === null ? indexer.removeFile(f) : indexer.indexFile(f));
    return tracker.end();
  };
  return { save };
}

const sentences = (s: Scene | null): string[] => (s ? narrate(s).map((b) => b.text) : []);

describe('change capture', () => {
  it('tells new classes, inheritance and rewired calls', async () => {
    const { save } = await setup();
    const scene = await save({
      'src/a.ts':
        "import { Base, help } from './base';\nexport class Child extends Base {}\n/** Runs the thing. More detail. */\nexport function run() {\n  return help();\n}\n",
    });
    const text = sentences(scene).join('\n');
    expect(text).toContain('New class Child. It is a kind of Base');
    expect(text).toContain('run now calls help instead of old.');
  });

  it('notices an edit inside a body', async () => {
    const { save } = await setup();
    const scene = await save({ 'src/base.ts': BASE['src/base.ts'].replace('return 1;', 'return 10;') });
    expect(scene!.nodes.filter((n) => n.state !== 'context').map((n) => `${n.state} ${n.name}`)).toEqual(['changed help']);
  });

  it('says nothing for blank lines and indentation', async () => {
    const { save } = await setup();
    expect(await save({ 'src/base.ts': `\n\n${BASE['src/base.ts'].replace('  return 1;', '      return 1;')}` })).toBeNull();
  });

  it('pairs a rename and warns about its callers', async () => {
    const { save } = await setup();
    const scene = await save({ 'src/base.ts': BASE['src/base.ts'].replace('function old()', 'function fresh()') });
    const text = sentences(scene).join('\n');
    expect(text).toContain('old is now called fresh.');
    expect(text).toContain('1 place that this edit did not change still uses the old name old, but it is now called fresh.');
  });

  it('does not count a caller whose call went away with it', async () => {
    const { save } = await setup();
    await save({ 'src/c.ts': "import { old } from './base';\nold();\n" });
    const gone = await save({ 'src/c.ts': null, 'src/base.ts': 'export class Base {}\n' });
    expect(gone!.affected.filter((x) => x.callers > 0).map((x) => x.who!.map((w) => w.file))).toEqual([['src/a.ts']]);
  });

  it('does not count top-level code that dropped its call', async () => {
    const { save } = await setup();
    await save({ 'src/c.ts': "import { old } from './base';\nold();\n", 'src/d.ts': "import { old } from './base';\nold();\n" });
    const gone = await save({ 'src/c.ts': 'export const c = 1;\n', 'src/base.ts': 'export class Base {}\n' });
    const files = gone!.affected.flatMap((x) => (x.who ?? []).map((w) => w.file));
    expect(files).toContain('src/d.ts');
    expect(files).not.toContain('src/c.ts');
  });

  it('counts a caller only while its call stands after a signature change', async () => {
    const use = "import { help } from './base';\nexport function use() {\n  return help();\n}\n";
    const base = BASE['src/base.ts'].replace('function help()', 'function help(n: number)');
    const a = await setup();
    await a.save({ 'src/b.ts': use });
    const dropped = await a.save({ 'src/base.ts': base, 'src/b.ts': 'export function use() {\n  return 1;\n}\n' });
    expect(dropped!.affected).toEqual([]);
    store?.dispose();
    const b = await setup();
    await b.save({ 'src/b.ts': use });
    const kept = await b.save({ 'src/base.ts': base });
    expect(kept!.affected.map((x) => x.callers)).toEqual([1]);
  });

  it('tells a one-line type once, not once per member', async () => {
    const one = 'export interface Conn { peerId: string; name: string; key: string }\n';
    const { save } = await setup({ 'src/conn.ts': one });
    const scene = await save({ 'src/conn.ts': one.replace('key: string }', 'key: string; addr: string }') });
    const shown = scene!.nodes.filter((n) => n.state !== 'context').map((n) => `${n.state} ${n.qualified}`).sort();
    expect(shown).toEqual(['added Conn.addr', 'changed Conn']);
    // A member's own signature still counts.
    const retyped = await save({ 'src/conn.ts': one.replace('name: string', 'name: number') });
    expect(retyped!.nodes.filter((n) => n.state !== 'context').map((n) => `${n.state} ${n.qualified}`)).toContain('changed Conn.name');
  });

  it('does not report the methods of a one-line object literal one by one', async () => {
    const lit = 'export function make() {\n  const a = 1;\n  return { apply() {}, dispose() {} };\n}\n';
    const { save } = await setup({ 'src/make.ts': lit });
    const scene = await save({ 'src/make.ts': lit.replace('dispose() {}', 'dispose() { a; }') });
    expect(scene!.nodes.filter((n) => n.state !== 'context').map((n) => `${n.state} ${n.qualified}`)).toEqual(['changed make']);
  });

  it('says in plain words what is wrong with the callers of a removed, renamed or re-signed symbol', async () => {
    const { save } = await setup();
    const gone = await save({ 'src/base.ts': 'export class Base {}\nexport function help() {\n  return 1;\n}\n' });
    expect(sentences(gone).join('\n')).toContain('1 place that this edit did not change still calls old, which was removed.');
    const { save: again } = await setup();
    const resigned = await again({ 'src/base.ts': BASE['src/base.ts'].replace('function old()', 'function old(n: number)') });
    expect(sentences(resigned).join('\n')).toContain('still calls old the old way. It may not pass what it now needs.');
  });

  it('holds a half-written file until it parses again', async () => {
    const { save } = await setup();
    const broken = await save({ 'src/base.ts': 'export class Base {\nexport function help( {\n' });
    expect(broken!.writing).toEqual(['src/base.ts']);
    expect(broken!.nodes).toEqual([]);
    const fixed = await save({ 'src/base.ts': `${BASE['src/base.ts']}export function extra() {}\n` });
    expect(fixed!.nodes.filter((n) => n.state !== 'context').map((n) => `${n.state} ${n.name}`)).toEqual(['added extra']);
  });

  it('reports a deleted file', async () => {
    const { save } = await setup();
    const scene = await save({ 'src/a.ts': null });
    expect(scene!.files).toEqual([{ path: 'src/a.ts', status: 'removed' }]);
    expect(sentences(scene).join('\n')).toContain('Removed function run.');
  });

  it('quotes only the first sentence of a comment', () => {
    expect(firstSentence('/** Runs the thing. More detail. */')).toBe('Runs the thing.');
    expect(firstSentence(null)).toBeUndefined();
  });
});
