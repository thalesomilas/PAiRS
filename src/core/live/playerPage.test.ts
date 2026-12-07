import * as vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { Scene, SceneLink, SceneNode } from './capture';
import { checkText, displayName, itemSentence, previousDisplay, wholeSentence } from './narrate';
import { playerHtml } from './playerHtml';
import { digest } from './rank';
import { playItem, playScene } from './stage';

const fn = (name: string, extra: Partial<SceneNode> = {}): SceneNode => ({
  key: `function a.ts ${name}`,
  name,
  qualified: name,
  kind: 'function',
  file: 'a.ts',
  line: 1,
  state: 'added',
  exported: true,
  ...extra,
});
const net = (nodes: SceneNode[]): Scene => ({ v: 1, id: 'net-reviewed', at: 1, files: [{ path: 'a.ts', status: 'changed' }], nodes, links: [], affected: [], writing: [], omitted: 0 });

describe('the first sentence of a picked item', () => {
  it('says what the item is for, from its comment', () => {
    const scene = net([fn('loadConfig', { doc: 'Reads the settings file.' })]);
    expect(playItem(scene, digest(scene)[0]!).beats[0]).toMatchObject({ quote: 'Reads the settings file.' });
  });

  it('says nothing about purpose when there is none', () => {
    const scene = net([fn('loadConfig')]);
    expect(playItem(scene, digest(scene)[0]!).beats[0]!.quote).toBeUndefined();
  });
});

const method = (qualified: string, extra: Partial<SceneNode> = {}): SceneNode => ({ ...fn(qualified.split('.').pop()!, extra), key: `method a.ts ${qualified}`, qualified, kind: 'method', ...extra });
const call = (from: SceneNode, to: SceneNode, state: SceneLink['state'] = 'added'): SceneLink => ({ from: from.key, to: to.key, kind: 'CALLS', state, uncertain: false });

describe('names in sentences', () => {
  it('always puts the owner before a method', () => {
    expect(displayName(method('CartStore.add'))).toBe('CartStore.add');
    expect(displayName(method('Cart::add'))).toBe('Cart.add');
    expect(displayName(method('.add', { name: 'add' }))).toBe('add');
  });

  it('gives the old name of a renamed method its owner too', () => {
    const n = method('CartStore.put', { state: 'renamed', previousName: 'add' });
    expect(previousDisplay(n)).toBe('CartStore.add');
    expect(previousDisplay(fn('b', { state: 'renamed', previousName: 'a' }))).toBe('a');
  });
});

describe('the box of a method', () => {
  const html = playerHtml('abc', 'vscode-resource:');
  const source = /function makeBox\(n\) \{[\s\S]*?\n  \}\n/.exec(html)![0];
  const draw = (n: object): Record<string, string> => {
    const said: Record<string, string> = {};
    const stub = (): object => ({ style: { setProperty: () => undefined }, addEventListener: () => undefined, appendChild: () => undefined });
    const ctx = {
      el: stub,
      div: (cls: string, text: string): object => ((said[cls] = text), stub()),
      KIND: { module: ['M', '#000'], method: ['m', '#000'] },
      BADGE: {},
      PAD: 0,
      W: 1,
      H: 1,
      boxLayer: stub(),
      highlight: () => undefined,
      vscode: {},
      scenes: [],
      si: 0,
    };
    vm.runInNewContext(`${source}; box = makeBox(n)`, { ...ctx, n, box: undefined });
    return said;
  };

  it('shows the method name in full and its owner on the small line', () => {
    const said = draw({ key: 'k', name: 'CartStoreWithAVeryLongName.add', kind: 'method', file: 'src/cart.ts', state: 'added' });
    expect(said['nm']).toBe('add');
    expect(said['loc']).toBe('method of CartStoreWithAVeryLongName · cart.ts');
  });

  it('leaves plain names and modules alone', () => {
    expect(draw({ key: 'k', name: 'cart.ts', kind: 'module', file: 'src/cart.ts', state: 'added' })).toMatchObject({ nm: 'cart.ts', loc: 'module · cart.ts' });
    expect(draw({ key: 'k', name: 'build.inner', kind: 'function', file: 'a.ts', state: 'added' })).toMatchObject({ nm: 'inner', loc: 'function in build · a.ts' });
  });
});

describe('what is wrong with the callers', () => {
  it('says a removed symbol is still called', () => {
    expect(checkText(fn('old', { state: 'removed' }), 2)).toBe('2 places that this edit did not change still call old, which was removed. Each one needs a look.');
  });

  it('says a renamed symbol is still used under its old name', () => {
    expect(checkText(method('Cart.put', { state: 'renamed', previousName: 'add' }), 1)).toBe('1 place that this edit did not change still uses the old name Cart.add, but it is now called Cart.put.');
  });

  it('says what a changed signature may leave wrong, from the facts told', () => {
    const resigned = (facts: string[]): SceneNode => fn('f', { state: 'changed', signature: { before: '()', after: '(a)' }, edit: { facts, code: [], effect: 'behaviour' } });
    expect(checkText(resigned(['It now also needs “a” from its callers.']), 1)).toContain('still calls f the old way. It may not pass what it now needs.');
    expect(checkText(resigned(['It now also accepts “a”, which callers may leave out.']), 3)).toContain('The new parameter is optional, so they should still fit.');
    expect(checkText(resigned(['It takes its parameters in a different order.']), 2)).toContain('They may pass the values in the old order.');
    expect(checkText(resigned([]), 2)).toContain('They may pass the wrong values.');
  });

  it('counts only callers the edit did not change, in the Check beat of a scene', () => {
    const gone = fn('old', { state: 'removed' });
    const caller = fn('use', { state: 'context' });
    const s: Scene = { ...net([gone, caller]), links: [call(caller, gone, 'removed')], affected: [{ key: gone.key, callers: 1, who: [caller] }] };
    const beats = playScene(s).beats.map((b) => b.text);
    expect(beats).toContain('1 place that this edit did not change still calls old, which was removed. Each one needs a look. Called from use.');
    // The caller did not decide to stop calling it.
    expect(beats.join('\n')).not.toContain('no longer calls');
  });
});

describe('the opening sentence', () => {
  it('says what happened to a changed method and how many callers were left as they were', () => {
    const m = method('Cart.add', { state: 'changed', signature: { before: '(a)', after: '(a, b)' }, edit: { facts: ['It now also needs “b” from its callers.'], code: [], effect: 'behaviour' } });
    const s: Scene = { ...net([m]), affected: [{ key: m.key, callers: 2 }] };
    expect(itemSentence(s, s, digest(s)[0]!)).toBe('In a.ts, the method Cart.add now also needs “b” from its callers. 2 places that this edit did not change call it as before.');
  });

  it('says a removed symbol is gone and who still calls it', () => {
    const gone = fn('old', { state: 'removed' });
    const s: Scene = { ...net([gone]), affected: [{ key: gone.key, callers: 1 }] };
    expect(itemSentence(s, s, digest(s)[0]!)).toBe('In a.ts, the function old was removed, and 1 place that this edit did not change still calls it.');
  });

  it('says a rename with the owner of both names', () => {
    const s = net([method('Cart.put', { state: 'renamed', previousName: 'add' })]);
    expect(itemSentence(s, s, digest(s)[0]!)).toBe('In a.ts, the method Cart.put was renamed from Cart.add.');
  });

  it('counts the new members of a new type and groups what a new function calls', () => {
    const type: SceneNode = { ...fn('Cart'), key: 'class a.ts Cart', kind: 'class' };
    const a = method('Cart.add');
    const b = method('Cart.remove');
    const helper = fn('log', { state: 'context' });
    const run = fn('run', { exported: false });
    const s: Scene = { ...net([type, a, b, run, helper]), links: [call(run, helper), call(run, a)] };
    const [first] = digest(s);
    expect(itemSentence(s, s, first!)).toContain('New class Cart in a.ts with 2 new members');
    const own = digest(s).find((i) => i.focus === run.key)!;
    expect(itemSentence(s, s, own)).toBe('New function run in a.ts, which calls log and Cart.add.');
  });

  it('says what a new dependency between folders is made of', () => {
    const from = fn('render', { file: 'ui/page.ts', key: 'function ui/page.ts render', state: 'changed' });
    const to = fn('open', { file: 'db/db.ts', key: 'function db/db.ts open', state: 'context' });
    const s: Scene = { ...net([from, to]), links: [call(from, to)], modules: [{ from: 'ui', to: 'db', cycle: true, links: [0] }] };
    const item = digest(s).find((i) => i.id.startsWith('module '))!;
    expect(itemSentence(s, s, item)).toBe('ui now depends on db, which it did not before: 1 new connection, for example render calls open. That closes a dependency cycle between folders.');
  });

  it('opens the whole picture with counts, the most important change and its comment', () => {
    const a = fn('login', { state: 'changed', signature: { before: '(u)', after: '(u, p)' }, edit: { facts: ['It now also needs “p” from its callers.'], code: [], effect: 'behaviour' }, doc: 'Signs a user in.' });
    const b = fn('logout');
    const s: Scene = { ...net([a, b]), affected: [{ key: a.key, callers: 1 }] };
    const text = wholeSentence(s, digest(s), 'reviewed', 1);
    expect(text).toBe('1 file changed since you last looked, in the top folder: 1 new and 1 changed symbols. Most important: in a.ts, the function login now also needs “p” from its callers. 1 place that this edit did not change calls it as before. Its comment says: “Signs a user in.” 1 change needs a look.');
  });
});
