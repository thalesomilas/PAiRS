import { describe, expect, it } from 'vitest';
import { describeEdit, describeSignature, MAX_CODE, newCode, openingLines } from './edits';

const edit = (before: string, after: string, file = 'a.ts') => describeEdit(before.split('\n'), after.split('\n'), file);
const body = (...lines: string[]): string => ['function f(a) {', ...lines.map((l) => `  ${l}`), '}'].join('\n');
const facts = (before: string[], after: string[]): string[] => edit(body(...before), body(...after)).facts;

describe('describeEdit', () => {
  it('tells conditions apart from what they gained or lost', () => {
    expect(facts(['if (a) go();'], ['if (a && b) go();'])).toEqual(['The check “a” now also needs “b”.']);
    expect(facts(['if (a || b) go();'], ['if (a) go();'])).toEqual(['The check “a” is no longer met by “b”.']);
    expect(facts(['if (n < 3) go();'], ['if (n <= 3) go();'])).toEqual(['The check “n < 3” is now “n <= 3”.']);
  });

  it('tells new and removed guards', () => {
    expect(facts(['go();'], ['if (!a) return;', 'go();'])).toEqual(['It now stops early when “!a”.']);
    expect(facts(['if (!a) throw new Error("x");', 'go();'], ['go();'])).toEqual(['It no longer fails with an error when “!a”.']);
    expect(facts(['go();'], ['go();', 'if (!on()) void setOn(true);'])).toEqual(['It now runs “setOn(true)” when “!on()”.']);
  });

  it('names the outer condition of a nested guard', () => {
    const py = (...l: string[]): string => ['def f(a):', ...l.map((x) => `    ${x}`)].join('\n');
    expect(edit(py('go()'), py('if a:', '    if not a.b:', '        return True', 'go()'), 'a.py').facts).toEqual(['It now returns “True” when “a” and “not a.b”.']);
  });

  it('tells values, results, waiting and arguments', () => {
    expect(facts(['const n = 3;'], ['const n = 5;'])).toEqual(['“n” went from 3 to 5.']);
    expect(facts(['return a;'], ['return a + 1;'])).toEqual(['It now returns “a + 1” instead of “a”.']);
    expect(facts(['await save(a);'], ['save(a);'])).toEqual(['It no longer waits for “save(a)” to finish.']);
    expect(facts(['const r = route(a, b);'], ['const r = route(a, b, groups);'])).toEqual(['It now also passes “groups” to “route”.']);
  });

  it('says only the words that differ in a long text', () => {
    const long = 'player --fullscreen rtp://0.0.0.0:1028/stream --intf dummy';
    expect(facts([`run('${long}')`], [`run('${long} --quiet')`])).toEqual(['In “run(…)”, the text now also has “--quiet”.']);
  });

  it('does not credit the symbol with what a callback returns', () => {
    const [fact] = facts(['xs.map((x) => {', '  return x;', '});'], ['xs.map((x) => {', '  return x + 1;', '});']);
    expect(fact).toBe('An inner function now returns “x + 1” instead of “x”.');
  });

  it('does not call a stored result a changed one', () => {
    expect(facts(['return make(a);'], ['const made = make(a);', 'keep(made);', 'return made;']).join()).not.toMatch(/return/);
  });

  it('knows comments, layout and a local rename from behaviour', () => {
    expect(edit(body('go(a, b);'), body('// why', 'go(', '  a,', '  b', ');')).effect).toBe('layout');
    expect(facts(['const x = 1;', 'go(x);'], ['const y = 1;', 'go(y);'])).toEqual(['Only the local name “x” changed, to “y”.']);
    expect(edit('def f():\n    if a:\n        b()\n        c()', 'def f():\n    if a:\n        b()\n    c()', 'a.py').effect).not.toBe('layout');
  });

  it('never quotes two sides that look the same', () => {
    const tail = 'x'.repeat(80);
    for (const f of facts([`if (${tail}.a(1) && b) go();`, `return { k: ${tail}, v: 1 };`], [`if (${tail}.a(2) && b) go();`, `return { k: ${tail}, v: 2, w };`])) {
      const quotes = f.match(/“[^”]*”/g) ?? [];
      expect(new Set(quotes).size, f).toBe(quotes.length);
    }
  });

  it('says nothing it cannot back up', () => {
    // A guess about what a branch "does" is not a fact.
    expect(facts(['go();'], ['if (a) log(a);', 'go();'])).not.toContainEqual(expect.stringContaining('special'));
    // A cut text keeps its brackets closed.
    expect(facts(['go();'], ['if (a) save(load(a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r));'])[0]).toBe('It now runs “save(load(…))” when “a”.');
    // Brackets with nothing readable inside are told as what they are.
    expect(facts(['return 1;'], ['return {};'])).toEqual(['It now returns “{}” instead of “1”.']);
    expect(facts(['go();'], ['if (a) return { a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s, t, u, v };'])[0]).toBe('It now returns an object when “a”.');
    // A caught error passed on is "an error", not a name.
    expect(facts(['go();'], ['go();', 'throw err;'])).toEqual(['It can now fail with an error.']);
  });

  it('does not call a declaration a step, nor a repeated value a loss', () => {
    expect(edit('interface I {\n  a: number;\n}', 'interface I {\n  a: number;\n  go(a: A): void;\n}').facts.join()).not.toContain('runs');
    expect(facts(['if (a) return 0;', 'return 1;'], ['return a ? 1 : 0;'])).not.toContainEqual('It no longer returns “0”.');
    expect(facts(['if (a) return a;', 'go();'], ['go();'])).toEqual([]);
  });

  it('leaves out the line of a longer expression, and a change of quotes', () => {
    expect(facts(['go();'], ['const x = a +', '  load(c);', 'go();']).join()).not.toContain('runs');
    expect(facts(["log = 'a b';"], ['log = "a b";'])).toEqual([]);
  });

  it('does not report a call that only moved into braces or was reflowed', () => {
    expect(edit(body('if (a) go(a);'), body('if (a) {', '  go(a);', '}')).facts.join()).not.toContain('runs');
    expect(edit(body('push(', '  one(),', ');'), body('push(one());')).facts.join()).not.toContain('no longer runs');
  });

  it('never cuts a quote in the middle of a word', () => {
    const head = 'class ValidateDiagramTool implements vscode.LanguageModelTool<';
    const [fact] = edit(`${head}ValidateDiagramInput> {\n}`, `${head}ValidateInput> {\n}`).facts;
    expect(fact).not.toMatch(/[a-z]…/);
    expect(fact).toContain('“ValidateDiagramInput” became “ValidateInput”');
  });

  it('does not name a place by its brackets or swap a whole line for a part', () => {
    const obj = (more: string): string => `{ aaaaaaaaaaaa: 1, bbbbbbbbbbbbbbbb: 2, cccccccccccccccccccc: 3, ddddddddddddd: 4${more} }`;
    expect(facts([obj('')], [obj(', e: 5')]).join()).not.toContain('{…}');
    expect(facts(['log("a", b);'], ['int n = b;'])).not.toContainEqual(expect.stringContaining('became'));
  });

  it('does not quote half an expression', () => {
    expect(facts(['const x = a;'], ['const x = a +;']).join()).not.toContain('also has');
    expect(facts(['const x = a;'], ['const x = a ||;']).join()).not.toContain('also has');
  });

  it('says where code went when a new function took it over', () => {
    const before = body('const x = load(a);', 'check(x, 1);', 'return x;').split('\n');
    const after = body('return part(a);').split('\n');
    const part = (...lines: string[]) => [newCode('part', ['function part(a) {', ...lines, '}'], 'a.ts')];
    const moved = describeEdit(before, after, 'a.ts', part('const x = load(a);', 'check(x, 1);', 'return x;'));
    expect(moved.facts[0]).toBe('Part of its code moved to the new “part”.');
    expect(moved.facts.join()).not.toContain('check(x, 1)');
    expect(describeEdit(before, after, 'a.ts', part('check(x, 1);')).facts.join()).not.toContain('moved to');
  });

  it('keeps the code short', () => {
    const many = Array.from({ length: 40 }, (_, i) => `step${i}();`);
    expect(edit(body(), body(...many)).code).toHaveLength(MAX_CODE);
    expect(openingLines(many).at(-1)?.text).toBe('… 33 more lines');
  });
});

describe('describeSignature', () => {
  it('tells needed from optional parameters', () => {
    expect(describeSignature('(a: A)', '(a: A, b: B, c?: C)', 'a.ts')).toEqual(['It now also needs “b” from its callers.', 'It now also accepts “c”, which callers may leave out.']);
    expect(describeSignature('(a, b)', '(b)', 'a.py')).toEqual(['It no longer takes “a”.']);
    expect(describeSignature('(a: A): B', '(a: A): C', 'a.ts')).toEqual(['It now gives back “C” instead of “B”.']);
  });
  it('says nothing when it cannot read a signature, or when two sides look alike', () => {
    expect(describeSignature('x = 1; foo(a)', 'x = 1; foo(a, b)', 'a.ts')).toEqual([]);
    expect(describeSignature('(a: Map<string, { k: number; v: string; w: number; z: number }>)', '(a: Map<string, { k: number; v: string; w: number; y: number }>)', 'a.ts')).toEqual([]);
  });
});
