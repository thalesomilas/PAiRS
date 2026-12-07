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
    expect(facts(['go();'], ['if (!a) return;', 'go();'])).toEqual(['It now stops early when “a” is false or empty.']);
    expect(facts(['if (!a) throw new Error("x");', 'go();'], ['go();'])).toEqual(['It no longer fails with an error when “a” is false or empty.']);
    expect(facts(['go();'], ['go();', 'if (!on()) void setOn(true);'])).toEqual(['It now runs “setOn(true)” when “on()” is false or empty.']);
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
    expect(fact).toBe('The code passed to “map” now returns “x + 1” instead of “x”.');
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
    expect(facts(['go();'], ['if (a) save(load(a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r));'])[0]).toBe('It now runs “save(load(a, …))” when “a”.');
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

describe('conditions in words', () => {
  const guard = (cond: string, file = 'a.ts'): string => {
    const code = file.endsWith('.py') ? ['def f(a):', `    if ${cond}:`, '        return', '    go()'] : file.endsWith('.go') ? ['func f(a int) {', `\tif ${cond} {`, '\t\treturn', '\t}', '\tgo()', '}'] : ['function f(a) {', `  if (${cond}) return;`, '  go();', '}'];
    const before = code.filter((l) => !/if|return|^\t}/.test(l));
    return describeEdit(before, code, file).facts[0] ?? '';
  };
  it('says negations, nulls, emptiness and comparisons', () => {
    expect(guard('!a')).toBe('It now stops early when “a” is false or empty.');
    expect(guard('not a', 'a.py')).toBe('It now stops early when “a” is false or empty.');
    expect(guard('!ok', 'a.go')).toBe('It now stops early when “ok” is false.');
    expect(guard('a == null')).toBe('It now stops early when “a” is missing.');
    expect(guard('x is not None', 'a.py')).toBe('It now stops early when “x” is not missing.');
    expect(guard('len(a) == 0', 'a.py')).toBe('It now stops early when “a” is empty.');
    expect(guard('a.length === 0')).toBe('It now stops early when “a” is empty.');
    expect(guard('n > 3 || m != "x"')).toBe('It now stops early when “n” is more than 3 or “m” is not "x".');
    expect(guard('n >= 3 && m < 2')).toBe('It now stops early when “n” is at least 3 and “m” is less than 2.');
  });
  it('keeps the code when it is not simple, mixed or bare', () => {
    expect(guard('a')).toBe('It now stops early when “a”.');
    expect(guard('a && (b || c)')).toBe('It now stops early when “a && (b || c)”.');
    expect(guard('a && b || c')).toBe('It now stops early when “a && b || c”.');
    expect(guard('!(a && b)')).toBe('It now stops early when “!(a && b)”.');
    expect(guard('a && b && c && d')).toBe('It now stops early when “a && b && c && d”.');
  });
  it('turns a check around only when it guards the same thing', () => {
    expect(facts(['if (dry_run) go();'], ['if (!dry_run) go();'])).toEqual(['The check “dry_run” is now the other way round.']);
    expect(facts(['if (a) x();'], ['if (!a) y();'])).toEqual(['It no longer runs “x()” when “a”.', 'It now runs “y()” when “a” is false or empty.']);
    expect(facts(['if (dry_run) return old;', 'go();'], ['if (dry_run) return new_text, null;', 'go();'])).toEqual(['It no longer returns “old” when “dry_run”.', 'It now returns “new_text, null” when “dry_run”.']);
  });
  it('does not say a part is no longer needed when it still stands', () => {
    expect(facts(['if (a || b) go();'], ['if (a) go();', 'if (b) go();'])).toEqual([]);
    expect(facts(['if (a && b) go();'], ['if (a) go();', 'if (b && c) stop();'])).toEqual(['It now runs “stop()” when “b && c”.']);
  });
});

describe('inner functions, arguments, size and logs', () => {
  it('names the inner function from the line that opens it', () => {
    expect(facts(['const go = () => {', '  a();', '};'], ['const go = () => {', '  a();', '  b();', '};'])).toEqual(['“go” now runs “b()”.']);
    expect(facts(['go();'], ['x.onclick = function () {', '  stop();', '};', 'go();'])).toEqual(['“x.onclick” now runs “stop()”.']);
    expect(facts(['go();'], ['function inner() {', '  stop();', '}', 'go();'])).toEqual(['“inner” now runs “stop()”.']);
    expect(facts(['xs.map((x) => {', '  go(x);', '});'], ['xs.map((x) => {', '  go(x);', '  stop(x);', '});'])).toEqual(['The code passed to “map” now runs “stop(x)”.']);
  });
  it('tells a replaced argument, a swapped call and a gained part', () => {
    expect(facts(['const r = get(true);'], ['const r = get(false);'])).toEqual(['It now passes false instead of true to “get”.']);
    expect(facts(['const r = load(a);'], ['const r = read(a);'])).toEqual(['It now calls “read” instead of “load”.']);
    expect(facts(['const n = a;'], ['const n = a + groups;'])).toEqual(['“n” now also uses “groups”.']);
    expect(facts(['const home = A(B());'], ['const home = C(A(B()));'])).toEqual(['“home” is now wrapped in “C”.']);
    expect(facts(['const s = { fontSize: 22, fontWeight: 1 };'], ['const s = { fontSize: 13, fontWeight: 2 };'])).toEqual(['“fontSize” went from 22 to 13.', '“fontWeight” went from 1 to 2.']);
  });
  it('says nothing about a rename, a reflow or an added list item it cannot place', () => {
    expect(facts(['go(e);'], ['go(e0);'])).toEqual([]);
    expect(facts(['f(a, s);'], ['f(a, _s);'])).toEqual([]);
    expect(edit('function f() {\n  try {\n    go();\n  } catch {\n    stop();\n  }\n}', 'function f() {\n  try {\n    go();\n  } catch (err) {\n    stop();\n  }\n}').facts).toEqual([]);
    expect(facts(['connect,'], ['connect, request, answerRequest,'])).toEqual(['It now also lists “request, answerRequest”.']);
    expect(edit('function f() {\n  g(\n    d: e is N\n      ? a\n      : b,\n  );\n}', 'function f() {\n  g(\n    d: e is N ? a : b,\n  );\n}').facts.join()).not.toContain('is now');
  });
  it('does not say a return is gone when a multi-line or called one stands in its place', () => {
    expect(facts(['return { a() {}, b() {} };'], ['return {', '  a() {},', '  b() {},', '  c() {},', '};']).join()).not.toContain('no longer returns');
    expect(facts(['if (!a) return false;', 'return true;'], ['if (!a) return drop(1);', 'return true;']).join()).not.toContain('no longer returns');
  });
  it('tells a big edit by its size, without making it a behaviour change', () => {
    const many = Array.from({ length: 30 }, (_, i) => `s${i}();`);
    const grown = edit(body('a();'), body(...many));
    expect(grown.facts[0]).toBe('It grew from 3 to 32 lines.');
    expect(grown.effect).not.toBe('behaviour');
    expect(edit(body(...many), body('a();')).facts[0]).toBe('It shrank from 32 to 3 lines.');
    expect(edit(body('a();', 'b();'), body('a();', 'b();', 'c();')).facts.join()).not.toMatch(/grew|shrank/);
  });
  it('tells logs by their text and groups similar calls', () => {
    expect(facts(['go();'], ['console.log(`Patch saved to ${p}`);', 'go();'])).toEqual(['It now logs “Patch saved to …”.']);
    const py = (...l: string[]): string => ['def f(a):', ...l.map((x) => `    ${x}`)].join('\n');
    expect(edit(py('go()'), py('print(f"Wrote {n} files to {d}")', 'go()'), 'a.py').facts).toEqual(['It now prints “Wrote … files to …”.']);
    expect(facts(['go();'], ['console.log(a);', 'go();'])).toEqual(['It now prints or logs a message.']);
    expect(facts(['go();'], ['run(1);', 'run(2);', 'run(3);', 'go();'])).toEqual(['It now runs “run(1)” and 2 more like it.']);
  });
  it('keeps a short first argument when it cuts a call', () => {
    const rest = 'b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s, t';
    expect(facts(['go();'], [`if (a) save(load("one", ${rest}));`, 'go();'])[0]).toBe('It now runs “save(load("one", …))” when “a”.');
    expect(facts(['go();'], [`if (a) save(load(a.b.c.d(e, f), ${rest}));`, 'go();'])[0]).toBe('It now runs “save(load(…))” when “a”.');
  });
});

describe('describeSignature', () => {
  it('tells needed from optional parameters', () => {
    expect(describeSignature('(a: A)', '(a: A, b: B, c?: C)', 'a.ts')).toEqual(['It now also needs “b” from its callers.', 'It now also accepts “c”, which callers may leave out.']);
    expect(describeSignature('(a, b)', '(b)', 'a.py')).toEqual(['It no longer takes “a”.']);
    expect(describeSignature('(a: A): B', '(a: A): C', 'a.ts')).toEqual(['It now gives back “C” instead of “B”.']);
  });
  it('tells a renamed parameter, but not an underscore or a guess', () => {
    expect(describeSignature('(_page: number, dpi: number)', '(index: number, dpi: number)', 'a.ts')).toEqual(['Its parameter “_page” is now called “index”.']);
    expect(describeSignature('(_tb: Toolbar = make())', '(tb: Toolbar = make())', 'a.ts')).toEqual([]);
    expect(describeSignature('(a, b)', '(a, c)', 'a.js')).toEqual(['Its parameter “b” is now called “c”.']);
    expect(describeSignature('(a, b)', '(c, d)', 'a.js')).toEqual(['It now also needs “c”, “d” from its callers.', 'It no longer takes “a”, “b”.']);
    expect(describeSignature('(a, b, c)', '(a, d)', 'a.js').join()).not.toContain('called');
    expect(describeSignature('(page, dpi)', '(index, dpi)', 'a.py')).toEqual(['Its parameter “page” is now called “index”.']);
    expect(describeSignature('({required int a})', '({required int b})', 'a.dart')).toEqual(['Its parameter “a” is now called “b”.']);
  });
  it('says nothing when it cannot read a signature, or when two sides look alike', () => {
    expect(describeSignature('x = 1; foo(a)', 'x = 1; foo(a, b)', 'a.ts')).toEqual([]);
    expect(describeSignature('(a: Map<string, { k: number; v: string; w: number; z: number }>)', '(a: Map<string, { k: number; v: string; w: number; y: number }>)', 'a.ts')).toEqual([]);
  });
});
