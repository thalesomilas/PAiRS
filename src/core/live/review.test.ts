import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { ExtractorImpl } from '../indexer/extractorImpl';
import { IndexerImpl } from '../indexer/codeIndexerImpl';
import { nodeListWorkspaceFiles, nodeReadFile } from '../indexer/nodeFsDeps';
import { fileQuerySource, ParserRegistryImpl } from '../indexer/parserRegistryImpl';
import { ChangeTracker, type Scene, type SceneLink, type SceneNode, type Since } from './capture';
import { digest, itemScene, MAX_PICTURE, type Item } from './rank';
import { buildReview, OVERVIEW_FROM } from './review';
import { MAX_BOXES } from './stage';
import { sourceReader } from './worktrees';

const AUTH = 'export function login(user: string) {\n  return user;\n}\n';
const BASE: Record<string, string> = {
  'src/auth/auth.ts': AUTH,
  'src/db/db.ts': 'export function open() {\n  return 1;\n}\n',
  'src/ui/page.ts': "import { login } from '../auth/auth';\nexport function render() {\n  return login('a');\n}\n",
  'src/ui/menu.ts': "import { login } from '../auth/auth';\nexport function menu() {\n  return login('b');\n}\n",
};

const stores: SqliteCodeStore[] = [];
afterEach(() => stores.splice(0).forEach((s) => s.dispose()));

async function setup(files: Record<string, string> = BASE) {
  const p = await indexProject(files);
  stores.push(p.store);
  const indexer = new IndexerImpl({
    store: p.store,
    parsers: new ParserRegistryImpl(path.join(__dirname, '../../../dist/grammars'), fileQuerySource(path.join(__dirname, '../indexer/queries'))),
    extractor: new ExtractorImpl(),
    listWorkspaceFiles: nodeListWorkspaceFiles(p.root),
    readFile: nodeReadFile(p.root),
  });
  const tracker = new ChangeTracker(p.store, sourceReader(p.root), () => 1000);
  await tracker.seed();
  const save = async (changes: Record<string, string | null>): Promise<void> => {
    for (const [f, text] of Object.entries(changes)) {
      fs.mkdirSync(path.dirname(path.join(p.root, f)), { recursive: true });
      if (text === null) fs.rmSync(path.join(p.root, f));
      else fs.writeFileSync(path.join(p.root, f), text);
    }
    await tracker.begin(Object.keys(changes));
    for (const [f, text] of Object.entries(changes)) await (text === null ? indexer.removeFile(f) : indexer.indexFile(f));
    await tracker.end();
  };
  const items = async (since: Since = 'reviewed') => {
    const net = await tracker.net(since);
    return net ? digest(net) : [];
  };
  return { tracker, save, items };
}

const lines = async (items: Promise<{ level: string; title: string; reason: string }[]>) =>
  (await items).map((i) => `${i.level}: ${i.title}: ${i.reason}`);

describe('net changes', () => {
  it('shows nothing for what was added, renamed and deleted again', async () => {
    const { save, tracker } = await setup();
    await save({ 'src/auth/auth.ts': `${AUTH}function helper() {}\n` });
    expect((await tracker.net('reviewed'))!.nodes.map((n) => n.name)).toContain('helper');
    await save({ 'src/auth/auth.ts': `${AUTH}function helper2() {}\n` });
    await save({ 'src/auth/auth.ts': AUTH });
    expect(await tracker.net('reviewed')).toBeNull();
  });

  it('adds up several bursts, and Mark reviewed starts again without losing the session', async () => {
    const { save, tracker, items } = await setup();
    await save({ 'src/auth/auth.ts': `${AUTH}export function first() {}\n` });
    await save({ 'src/db/db.ts': `${BASE['src/db/db.ts']}export function second() {}\n` });
    expect((await items()).map((i) => i.title).sort()).toEqual(['first', 'second']);
    await tracker.markReviewed();
    expect(await items()).toEqual([]);
    await save({ 'src/auth/auth.ts': `${AUTH}export function first() {}\nexport function third() {}\n` });
    expect((await items()).map((i) => i.title)).toEqual(['third']);
    expect((await items('session')).map((i) => i.title).sort()).toEqual(['first', 'second', 'third']);
  });

  it('keeps what is still being written when marked reviewed', async () => {
    const { tracker, save } = await setup();
    await tracker.begin(['src/auth/auth.ts']);
    await tracker.markReviewed();
    await save({ 'src/auth/auth.ts': `${AUTH}export function late() {}\n` });
    expect((await tracker.net('reviewed'))!.nodes.map((n) => n.name)).toContain('late');
  });
});

describe('ranking', () => {
  it('raises a signature change that unchanged code still calls, and draws those callers', async () => {
    const { save, tracker, items } = await setup();
    await save({ 'src/auth/auth.ts': AUTH.replace('user: string', 'user: string, password: string') });
    const [first] = await items();
    expect(`${first!.level}: ${first!.title}: ${first!.reason}`).toBe('attention: login: now also needs “password” from its callers, 2 unchanged callers');
    const picture = itemScene((await tracker.net('reviewed'))!, first!);
    expect(picture.scene.nodes.map((n) => n.name).sort()).toEqual(['login', 'menu', 'render']);
    expect(picture.scene.links.filter((l) => l.state === 'context')).toHaveLength(2);
  });

  it('raises a new dependency between modules, and says when it closes a cycle', async () => {
    const { save, items } = await setup();
    await save({ 'src/db/db.ts': "import { render } from '../ui/page';\nexport function open() {\n  return render();\n}\n" });
    const first = (await items())[0]!;
    expect(first.level).toBe('attention');
    expect(first.title).toMatch(/db now depends on .*ui/);
    expect(first.reason).toBe('new dependency between modules');
    await save({ 'src/ui/menu.ts': "import { login } from '../auth/auth';\nimport { open } from '../db/db';\nexport function menu() {\n  return login(String(open()));\n}\n" });
    expect((await items()).filter((i) => i.level === 'attention').every((i) => i.reason.includes('closes a cycle'))).toBe(true);
  });

  it('sorts the rest into structure and detail, with test files counted apart', async () => {
    const { save, items } = await setup();
    await save({
      'src/db/db.ts': 'export function open() {\n  return 2;\n}\nexport class Pool {}\nfunction tidy() {}\n',
      'src/db/db.test.ts': 'export function check() {}\n',
    });
    expect(await lines(items())).toEqual([
      'structure: Pool: new class',
      'structure: open: now returns “2” instead of “1”',
      'detail: check: in a test: new',
      'detail: tidy: new private function',
    ]);
  });

  it('never draws more than seven boxes, and says how many are left', async () => {
    const callers = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/ui/c${i}.ts`, `import { login } from '../auth/auth';\nexport function c${i}() {\n  return login('x');\n}\n`]));
    const { save, tracker, items } = await setup({ 'src/auth/auth.ts': AUTH, ...callers });
    await save({ 'src/auth/auth.ts': null });
    const item = (await items()).find((i) => i.title === 'login')!;
    expect(item.reason).toBe('removed, 12 unchanged callers');
    const picture = itemScene((await tracker.net('reviewed'))!, item);
    expect(picture.scene.nodes.length).toBe(MAX_PICTURE);
    expect(picture.hidden).toBeGreaterThan(0);
  });
});

describe('picture of an item', () => {
  const node = (key: string, state: SceneNode['state']): SceneNode => ({ key, name: key, kind: 'function', file: `${key}.ts`, state }) as SceneNode;
  const scene = (links: SceneLink[]): Scene =>
    ({ v: 1, id: 's', at: 0, files: [], nodes: [node('t', 'changed')], links, affected: [{ key: 't', callers: 1, who: [node('c', 'context')] }], writing: [], omitted: 0 }) as Scene;
  const item = { id: 'i', focus: 't', keys: ['t', 'c'] } as unknown as Item;
  const calls = (s: Scene) => itemScene(s, item).scene.links.filter((l) => l.kind === 'CALLS' && l.state !== 'removed');

  it('adds no second call for a pair the scene already draws', () => {
    expect(calls(scene([{ from: 'c', to: 't', kind: 'CALLS', state: 'added', uncertain: false }]))).toHaveLength(1);
    expect(calls(scene([]))).toHaveLength(1);
  });

  it('still draws the kept call when the only link of the pair is a removed one', () => {
    expect(calls(scene([{ from: 'c', to: 't', kind: 'CALLS', state: 'removed', uncertain: false }]))).toHaveLength(1);
  });
});

describe('scope', () => {
  const many = Object.fromEntries(Array.from({ length: OVERVIEW_FROM }, (_, i) => [`src/ui/w${i}.ts`, `export function w${i}() {}\n`]));

  it('says where a long view is, and narrows it to one folder or module', async () => {
    const { save, tracker } = await setup();
    await save({ ...many, 'src/db/db.ts': 'export function open() {\n  return 1;\n}\nexport class Pool {}\n' });
    const sources = [{ id: 'a', label: 'a', net: await tracker.net('reviewed') }];
    const whole = buildReview(sources, 'reviewed').view;
    expect(whole.scopes).toEqual(['src', 'src/db', 'src/ui']);
    expect(whole.overview.map((r) => `${r.module} ${r.structure}`)).toEqual([`src/ui ${OVERVIEW_FROM}`, 'src/db 1']);
    const db = buildReview(sources, 'reviewed', 'src/db').view;
    expect(db.items.map((i) => i.title)).toEqual(['Pool']);
    expect(db.outside).toEqual({ total: OVERVIEW_FROM, attention: 0 });
    expect(db.overview).toEqual([]);
    expect(buildReview(sources, 'reviewed', 'src').view.outside.total).toBe(0);
    expect(buildReview(sources, 'reviewed', 'src/d').view.items).toEqual([]);
  });

  it('draws the whole picture of many changes in one capped diagram, last in the plays', async () => {
    const { save, tracker } = await setup();
    await save({ ...many, 'src/db/db.ts': 'export function open() {\n  return 1;\n}\nexport class Pool {}\n' });
    const review = buildReview([{ id: 'a', label: 'a', net: await tracker.net('session') }], 'session');
    const v = review.view;
    expect(v.overall).toBe('a\noverall');
    const whole = v.plays[v.plays.length - 1]!;
    expect(whole.id).toBe(v.overall);
    expect(whole.beats).toHaveLength(1);
    expect(whole.beats[0]!.stage.boxes.length).toBe(MAX_BOXES);
    expect(whole.beats[0]!.text).toMatch(/^21 files changed during this session, across 2 folders: \d+ new symbols\. Most important: New .*\. The 12 most important of 21 are drawn\.$/);
    const db = buildReview([{ id: 'a', label: 'a', net: await tracker.net('session') }], 'session', 'src/db').view;
    expect(db.plays.every((p) => p.headline !== 'Whole picture')).toBe(true);
    expect(review.play(v.overall!)).toBe(whole);
    expect(review.find(v.overall!)!.scene!.nodes.length).toBe(MAX_BOXES);
  });
});

describe('ranking tests', () => {
  it('does not ask for attention when only a test changes what it inherits', () => {
    const node = (key: string, file: string, state: 'changed' | 'context') => ({ key, name: key, qualified: key, kind: 'class', file, state, exported: true });
    const items = digest({
      v: 1,
      id: 's',
      at: 0,
      files: [],
      nodes: [node('Fake', 'src/a.test.ts', 'changed'), node('Base', 'src/base.ts', 'context')],
      links: [{ from: 'Fake', to: 'Base', kind: 'EXTENDS', state: 'added', uncertain: false }],
      affected: [],
      writing: [],
      omitted: 0,
    } as unknown as Scene);
    expect(items.map((i) => i.level)).toEqual(['detail']);
  });
});

describe('review', () => {
  it('merges sources, labels their items and keeps attention first', async () => {
    const a = await setup();
    const b = await setup();
    await a.save({ 'src/db/db.ts': `${BASE['src/db/db.ts']}export class Pool {}\n` });
    await b.save({ 'src/auth/auth.ts': AUTH.replace('user: string', 'id: number') });
    const found: { id: string; label: string; net: Scene | null }[] = [
      { id: '/a', label: 'main checkout (main)', net: await a.tracker.net('reviewed') },
      { id: '/b', label: 'agent (feature)', net: await b.tracker.net('reviewed') },
    ];
    const review = buildReview(found, 'reviewed');
    expect(review.view.items.map((i) => `${i.level} ${i.title} ${i.source}`)).toEqual(['attention login 1', 'structure Pool 0']);
    expect(review.view.counts).toEqual({ attention: 1, structure: 1, detail: 0 });
    expect(review.view.plays.map((p) => p.id)).toEqual([review.view.items[0]!.id]);
    expect(review.view.plays[0]!.headline).toBe('agent (feature) · login: now takes “id: number” in place of “user: string”, 2 unchanged callers');
    expect(review.play(review.view.items[1]!.id)!.beats[0]!.title).toBe('Worth knowing');
    expect(review.find(review.view.items[1]!.id)!.source).toBe('/a');
  });
});
