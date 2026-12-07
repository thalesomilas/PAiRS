/**
 * Says what an edit did, from the lines before and after: a check that is gone,
 * a value that changed, a new early exit. Reads lines and tokens, not syntax
 * trees, so it works for every language and quotes the code instead of
 * interpreting it. No model. What it does not recognise is left to the code lines.
 */

export interface CodeLine {
  sign: '+' | '-' | ' ';
  text: string;
}

export interface Edit {
  /** Full sentences, most telling first. Those about the symbol itself start with "It ". */
  facts: string[];
  /** A few of the changed lines. */
  code: CodeLine[];
  /** `layout`: comments, line breaks or a local name only. `behaviour`: a condition, exit, result or error path differs. */
  effect: 'layout' | 'behaviour' | 'other';
}

export const MAX_FACTS = 4;
export const MAX_CODE = 8;
/** Line pairs compared at most; a bigger rewrite is only shown, not described. */
const MAX_CELLS = 1_000_000;

const HASH_COMMENTS = /\.(py|rb|gd)$/i;
const INDENTED = /\.(py|gd)$/i;
const TOKEN = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\d[\w.]*|[\p{L}_$][\p{L}\p{N}_$]*|=>|->|\?\?=?|\?\.|[=!<>]=?=?|&&|\|\||[-+*/%&|^:]=|\S/gu;

interface Line {
  orig: string;
  /** The line without comments; empty for a comment. */
  code: string;
  tokens: string[];
  /** The tokens with a trailing comma, to compare whole bodies. */
  allTokens: string[];
  /** Belongs to a function inside the symbol, so its exits are not the symbol's own. */
  inner?: boolean;
}

/** Cut a trailing line comment, leaving comment marks inside strings alone. */
function withoutComment(text: string, hash: boolean): string {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === '`' || (c === "'" && text.indexOf("'", i + 1) > 0)) quote = c;
    else if (hash ? c === '#' : c === '/' && text[i + 1] === '/' && text[i - 1] !== ':' && text[i - 1] !== '\\') return text.slice(0, i).trim();
  }
  return text.trim();
}

function read(lines: readonly string[], file: string): Line[] {
  const hash = HASH_COMMENTS.test(file);
  let until = '';
  return lines.map((orig) => {
    let text = orig.trim();
    if (until) {
      const end = text.indexOf(until);
      if (end < 0) return { orig, code: '', tokens: [], allTokens: [] };
      text = text.slice(end + until.length);
      until = '';
    }
    const open = hash ? /^(?:"""|''')/.exec(text)?.[0] : /^\/\*/.test(text) ? '*/' : undefined;
    if (open) {
      const end = text.indexOf(open, hash ? 3 : 2);
      if (end < 0) until = open;
      text = end < 0 ? '' : text.slice(end + open.length);
    }
    if (!hash) text = text.replace(/\s\/\*.*?\*\//g, '');
    // A trailing comma says nothing, except in Python, where it makes a tuple.
    const full = withoutComment(text, hash);
    const code = hash ? full : full.replace(/,$/, '');
    return { orig, code, tokens: code.match(TOKEN) ?? [], allTokens: full.match(TOKEN) ?? [] };
  });
}

interface Hunk {
  del: Line[];
  ins: Line[];
}

/** Runs of differing lines, or null when there is too much to compare. */
function hunksOf(a: Line[], b: Line[]): Hunk[] | null {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo]!.code === b[lo]!.code) lo++;
  let ea = a.length;
  let eb = b.length;
  while (ea > lo && eb > lo && a[ea - 1]!.code === b[eb - 1]!.code) {
    ea--;
    eb--;
  }
  const n = ea - lo;
  const m = eb - lo;
  if (n * m > MAX_CELLS) return null;
  const w = m + 1;
  const len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * w + j] = a[lo + i]!.code === b[lo + j]!.code ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
    }
  }
  const out: Hunk[] = [];
  let open: Hunk | undefined;
  const hunk = (): Hunk => (open ??= (out.push({ del: [], ins: [] }), out[out.length - 1]!));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[lo + i]!.code === b[lo + j]!.code) {
      open = undefined;
      i++;
      j++;
    } else if (j >= m || (i < n && len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) hunk().del.push(a[lo + i++]!);
    else hunk().ins.push(b[lo + j++]!);
  }
  return out;
}

/** Cut to `max` characters, never in the middle of a word. */
const clip = (s: string, max = 60): string => {
  if (s.length <= max) return s;
  let cut = s.slice(0, max - 1);
  if (/\w/.test(s[max - 1]!) && /\w$/.test(cut)) cut = cut.replace(/\w+$/, '') || cut;
  return `${cut.trimEnd()}…`;
};

const CLOSES: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** Offsets of brackets in `s` outside strings, as [open, close, depth]; close is -1 when it runs on over the next line. Null when one closes that never opened. */
function brackets(s: string): [number, number, number][] | null {
  const out: [number, number, number][] = [];
  const open: [number, number, number][] = [];
  for (const m of s.matchAll(TOKEN)) {
    const t = m[0];
    if (t in CLOSES) {
      const pair: [number, number, number] = [m.index, -1, open.length];
      out.push(pair);
      open.push(pair);
    } else if (t === ')' || t === ']' || t === '}') {
      const pair = open.pop();
      if (!pair || CLOSES[s[pair[0]]!] !== t) return null;
      pair[1] = m.index;
    }
  }
  return out;
}

/** Code short enough to read in a sentence: what is inside brackets goes first, deepest first. */
function abridge(code: string, max = 60): string {
  let s = code.replace(/[;,]\s*$/, '').replace(/([^\s(])\s*\{$/, '$1').trim();
  const cut = brackets(s)?.find(([, close]) => close < 0);
  if (cut) s = `${s.slice(0, cut[0] + 1)}…${CLOSES[s[cut[0]]!]}`;
  while (s.length > max) {
    const pairs = (brackets(s) ?? []).filter(([o, c]) => c - o > 2);
    const deepest = Math.max(...pairs.map((p) => p[2]));
    const at = pairs.filter((p) => p[2] === deepest).sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    if (!at) break;
    s = `${s.slice(0, at[0] + 1)}…${s.slice(at[1])}`;
  }
  return closed(clip(s, max));
}

/** A cut text with its open brackets closed, so a quote never ends mid-call. */
function closed(s: string): string {
  if (!s.endsWith('…')) return s;
  const open: string[] = [];
  for (const [t] of s.matchAll(TOKEN)) {
    if (t in CLOSES) open.push(CLOSES[t]!);
    else if (t === open.at(-1)) open.pop();
  }
  return s + open.reverse().join('');
}

const q = (s: string, max?: number): string => `“${abridge(s, max)}”`;
/** A value as words; brackets with nothing readable inside become what they are. */
function val(s: string, max?: number): string {
  const t = abridge(s, max);
  return /^[{[(]…[}\])]$/.test(t) ? (t[0] === '{' ? 'an object' : t[0] === '[' ? 'a list' : 'a value') : `“${t}”`;
}
const same = (a: string, b: string): boolean => a.replace(/[;,]$/, '') === b.replace(/[;,]$/, '');
const isWord = (t: string | undefined): boolean => t !== undefined && /^[\p{L}_$]/u.test(t);
const isValue = (t: string | undefined): boolean => t !== undefined && /^(["'`\d]|(true|false|True|False)$)/.test(t);

interface Branch {
  word: 'if' | 'while';
  cond: string;
  rest: string;
}

/** `if (cond) rest`, `elif cond: rest`, `if cond {`. */
function branch(code: string): Branch | undefined {
  const m = /^(?:\}\s*)?(?:(?:else\s+)?if|elif|elsif|while)\b\s*(.*)$/.exec(code);
  if (!m) return undefined;
  const word = /\bwhile\b/.test(code.slice(0, code.length - m[1]!.length)) ? 'while' : 'if';
  const s = m[1]!;
  if (s[0] === '(') {
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')' && --depth === 0) {
        const rest = s.slice(i + 1).trim();
        // `if (a) and (b):` is one condition.
        if (/^(and|or|&&|\|\||[<>=!+\-*/.])/.test(rest)) break;
        return { word, cond: s.slice(1, i).trim(), rest: rest.replace(/^[{:]\s*/, '') };
      }
    }
  }
  const end = /^(.*?)(?:\s*\{\s*(.*)|\s+then\b\s*(.*)|:\s*((?:return|raise|continue|break|pass)\b.*)?)$/.exec(s);
  // A condition that runs on over the next line is not quoted.
  return end?.[1] ? { word, cond: end[1].trim(), rest: (end[2] ?? end[3] ?? end[4] ?? '').trim() } : undefined;
}

/** What leaving at `code` means, as "stops early when"; undefined when it does not leave. */
function leaving(code: string): { now: string; gone: string; value?: string } | undefined {
  const m = /^(return|throw|raise|continue|break|panic!?)\b\s*(.*)$/.exec(code.replace(/\s*\}$/, ''));
  if (!m) return undefined;
  const value = m[2]!.replace(/;$/, '').trim();
  if (m[1] === 'continue') return { now: 'now skips an item', gone: 'no longer skips an item' };
  if (m[1] === 'break') return { now: 'now leaves the loop', gone: 'no longer leaves the loop' };
  if (m[1] !== 'return') return { now: 'now fails with an error', gone: 'no longer fails with an error' };
  return value ? { now: `now returns ${val(value, 40)}`, gone: `no longer returns ${val(value, 40)}`, value } : { now: 'now stops early', gone: 'no longer stops early' };
}

interface Fact {
  text: string;
  weight: number;
}

const LOG = /^(?:console\.\w+|print(?:ln|f)?!?|debugPrint|logger?\.\w+|logging\.\w+|fmt\.Print\w*|puts|System\.out\.print\w*)\s*\(/;
const CALL = /^(?:await\s+|void\s+|yield\s+)*((?:[\p{L}_$][\p{L}\p{N}_$]*(?:\?\.|\.|::|->))*[\p{L}_$][\p{L}\p{N}_$]*)\s*\(/u;
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'super', 'def', 'fn', 'func', 'with', 'match', 'when', 'elif', 'assert', 'del', 'print', 'sizeof', 'else', 'except', 'and', 'or', 'not']);

const CONTROL = /^(?:\}\s*)?(?:if|else|elif|elsif|for|while|switch|match|catch|except|try|finally|with|do|return|await|new)\b/;
/** The line that declares a function; its parameters are told by `describeSignature`. */
const isHeader = (c: string): boolean => /^(?:(?:export|default|async|pub|static|public|private|protected|override)\s+)*(?:function|def|fn|func)\b/.test(c) || (!CONTROL.test(c) && /^[\w\s<>*&:~$#?]+\([^=]*\)[^=()]*\{$/.test(c));
const depthOf = (l: Line): number => l.orig.length - l.orig.trimStart().length;
const callOf = (c: string): string | undefined => {
  const name = CALL.exec(c)?.[1];
  // `go(a: A): void;` declares a member, it does not call one.
  return name && !NOT_CALLS.has(name) && !isHeader(c) && !/\)\s*:\s*[^()]+;?$/.test(c) ? c.replace(/^(?:void|await)\s+/, '') : undefined;
};
/** A line that ends on an operator or a comma goes on in the next. */
const CARRIES_ON = /(?:,|&&|\|\||\?\?|[*/%?=]|(?<![+-])[+-])\s*$/;
const who = (l: Line): string => (l.inner ? 'An inner function' : 'It');

/** Facts about lines that only exist on one side. */
function oneSided(lines: Line[], now: boolean, still: ReadonlySet<string> = new Set(), other = ''): Fact[] {
  const out: Fact[] = [];
  const it = now ? 'now' : 'no longer';
  // A call the other side still has, only moved or reflowed, did not come or go.
  const fresh = (call: string | undefined): string | undefined => (call && !other.includes(call.replace(/;$/, '')) ? call : undefined);
  // Behaviour that went away outranks behaviour that came.
  const up = now ? 0 : 5;
  /** Conditions of the new (or gone) branches around the current line. */
  let around: { depth: number; cond: string }[] = [];
  lines.forEach((l, i) => {
    const c = l.code;
    const depth = depthOf(l);
    around = around.filter((x) => x.depth < depth);
    const b = branch(c);
    if (b?.word === 'if') {
      const next = lines[i + 1] && depthOf(lines[i + 1]!) > depth ? lines[i + 1]!.code : '';
      const body = b.rest || next;
      const conds = [...around.map((x) => x.cond), b.cond].map((x) => q(x)).slice(-2).join(' and ');
      const leave = leaving(body);
      const call = LOG.test(body) ? undefined : fresh(callOf(body));
      // A branch that only holds another one is told with it; `if (x) return x` says nothing more than the value.
      if (leave && leave.value === b.cond) {
        // nothing to add
      } else if (leave) out.push({ text: `${who(l)} ${now ? leave.now : leave.gone} when ${conds}.`, weight: 80 + up });
      else if (call) out.push({ text: `${who(l)} ${it} runs ${q(call, 50)} when ${conds}.`, weight: 64 + up });
      if (!b.rest) around.push({ depth, cond: b.cond });
      return;
    }
    if (b) {
      out.push({ text: `${who(l)} ${it} repeats while ${q(b.cond)}.`, weight: 60 + up });
      return;
    }
    if (/^(?:\}\s*)?(?:catch|except|rescue)\b/.test(c)) {
      out.push({ text: now ? 'It now catches errors here.' : 'It no longer catches errors here.', weight: 78 + up });
      return;
    }
    const loop = /^for\b\s*(?:await\s*)?(.*?)\s*[:{]?$/.exec(c)?.[1];
    if (loop) {
      const head = loop.startsWith('(') ? (brackets(loop)?.[0]?.[1] ?? -1) : loop.length;
      const over = head > 0 ? /(?:\bof\b|\bin\b|\brange\b|\s:)\s*(.*)$/.exec(loop.slice(0, head).replace(/^\(/, ''))?.[1] : undefined;
      if (over) out.push({ text: `${who(l)} ${it} loops over ${q(over, 40)}.`, weight: 55 + up });
      return;
    }
    // Told with its branch.
    if (around.length && branch(lines[i - 1]?.code ?? '')) return;
    const fails = /^(?:throw|raise)\s+(?:new\s+)?(.*)$/.exec(c);
    if (fails) {
      // `throw err` passes on an error that was caught.
      const what = /^[a-z_$][\w$]*;?$/.test(fails[1]!) ? 'an error' : q(fails[1]!, 50);
      out.push({ text: `${who(l)} ${now ? 'can now fail' : 'no longer fails'} with ${what}.`, weight: 70 + up });
      return;
    }
    const result = /^return\s+(.+)$/.exec(c);
    if (result) {
      // Gone from here, but another return (`x ? 1 : 0`) may still give it.
      if (!now && still.has(result[1]!.replace(/;$/, ''))) return;
      out.push({ text: `${who(l)} ${now ? 'can now return' : 'no longer returns'} ${val(result[1]!, 50)}.`, weight: 58 + up });
      return;
    }
    if (LOG.test(c)) {
      out.push({ text: now ? 'It now prints or logs a message.' : 'It no longer prints or logs a message.', weight: 20 });
      return;
    }
    // Part of a longer expression, not a step of its own.
    if (/^[?:.+|&]/.test(lines[i + 1]?.code ?? '') || /[,([=]\s*$|[*/%?&|+-]\s*$/.test(lines[i - 1]?.orig ?? '') || CARRIES_ON.test(l.orig)) return;
    const call = fresh(callOf(c));
    if (call) out.push({ text: `${who(l)} ${it} runs ${q(call, 50)}.`, weight: 40 + up });
  });
  return out;
}

/** The tokens two lines do not share, as one run on each side. */
function between(a: string[], b: string[]): { was: string[]; now: string[]; at: number } {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
  let end = 0;
  while (end < a.length - lo && end < b.length - lo && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { was: a.slice(lo, a.length - end), now: b.slice(lo, b.length - end), at: lo };
}

/** `a && b` next to `a`: the part one condition has on top of the other. */
function extra(longer: string, shorter: string): { op: 'and' | 'or'; part: string } | undefined {
  const m = longer.startsWith(shorter) ? /^\s*(&&|\|\||and\b|or\b)\s*(.+)$/.exec(longer.slice(shorter.length)) : longer.endsWith(shorter) ? /^(.+?)\s*(&&|\|\||\band|\bor)\s*$/.exec(longer.slice(0, longer.length - shorter.length)) : null;
  if (!m) return undefined;
  const [op, part] = longer.startsWith(shorter) ? [m[1]!, m[2]!] : [m[2]!, m[1]!];
  const or = op === '||' || op === 'or';
  // Mixed operators do not split this simply.
  if ((or ? /&&|\band\b/ : /\|\||\bor\b/).test(longer)) return undefined;
  return { op: or ? 'or' : 'and', part };
}

/** Source text of `count` tokens from `at`. */
function textOf(code: string, at: number, count: number): string {
  const toks = [...code.matchAll(TOKEN)];
  const [first, last] = [toks[at], toks[at + count - 1]];
  return count > 0 && first && last ? code.slice(first.index, last.index + last[0].length) : '';
}

/** The call whose arguments hold token `at`; undefined inside an object, a list or plain brackets. */
function callAround(tokens: string[], at: number): string | undefined {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (t === ')' || t === ']' || t === '}') depth++;
    else if (t in CLOSES && depth-- === 0) return t === '(' && isWord(tokens[i - 1]) && !NOT_CALLS.has(tokens[i - 1]!) ? tokens[i - 1] : undefined;
  }
  return undefined;
}

/** Two long texts, cut down to the words that differ. */
function textChange(was: string, now: string): string {
  const [a, b] = [was.slice(1, -1).split(/\s+/), now.slice(1, -1).split(/\s+/)];
  const d = between(a, b);
  const part = (ws: string[]): string => `“${clip(ws.join(' '), 50)}”`;
  if (was.length <= 40 && now.length <= 40) return `${was} became ${now}`;
  if (!d.was.length && d.now.length) return `the text now also has ${part(d.now)}`;
  if (!d.now.length && d.was.length) return `the text no longer has ${part(d.was)}`;
  return d.was.length + d.now.length < (a.length + b.length) / 2 ? `${part(d.was)} became ${part(d.now)} in the text` : 'the text changed';
}

/** The one part that differs between two versions of a line, when it is short enough to say. `where` names the line. */
function partChange(a: Line, b: Line, where: string): string | undefined {
  const d = between(a.tokens, b.tokens);
  const was = textOf(a.code, d.at, d.was.length);
  const now = textOf(b.code, d.at, d.now.length);
  if (!(brackets(was)?.every((x) => x[1] >= 0) && brackets(now)?.every((x) => x[1] >= 0))) return undefined;
  const bare = (s: string): string => s.replace(/^,\s*|\s*,$/g, '');
  if (!was || !now) {
    const part = was || now;
    if (bare(part).length > 50 || /^[:.]\s/.test(part) || !/[\p{L}\d]/u.test(part)) return undefined;
    // A piece that starts or ends on an operator is half of something.
    const edge = bare(part).trim();
    if (/^[+\-*/%&|^?:=<>]/.test(edge) || /[+\-*/%&|^?:=<>]$/.test(edge) || /^(?:const|let|var|final|auto|val|async|await|new|static|export)$/.test(edge)) return undefined;
    const step = /^;|;$/.test(part) ? callOf(part.replace(/^;\s*/, '')) : undefined;
    if (step) return `It ${now ? 'now' : 'no longer'} runs ${q(step)}.`;
    const call = /^,|,$/.test(part) ? callAround(b.tokens, d.at) : undefined;
    if (call) return `It ${now ? 'now also passes' : 'no longer passes'} ${q(bare(part))} to ${q(call)}.`;
    return `${where} ${now ? 'now also has' : 'no longer has'} ${q(bare(part))}.`;
  }
  // A lone operator or bracket says nothing without its surroundings.
  // The whole line swapped for another is a rewrite, not a part that differs.
  if (was.length >= a.code.length - 1 || now.length >= b.code.length - 1) return undefined;
  if (was.length > 45 || now.length > 45 || !/[\p{L}\d]/u.test(was) || !/[\p{L}\d]/u.test(now)) return undefined;
  // Two changes on one line, or only `const` for `let`.
  if (/^[,:]|,\s/.test(was.replace(/\(.*\)/, '')) || /^[,:]|,\s/.test(now.replace(/\(.*\)/, '')) || /^(?:const|let|var|final|auto|val)$/.test(now)) return undefined;
  return `${q(was)} became ${q(now)} in ${where}.`;
}

const TARGET = /^(?:(?:export|const|let|var|final|static|readonly|private|public|protected|auto|val|mut)\s+)*([\p{L}_$][\p{L}\p{N}_$.]*)\s*(?::[^=]*?)?\s*(?:=(?![=>])|:)\s*(.+)$/u;

/** Facts about one line that became another. */
function rewritten(a: Line, b: Line): Fact[] {
  if (same(a.code, b.code) || isHeader(b.code) || isHeader(a.code)) return [];
  // Only the kind of quote changed.
  const plain = (t: string): string => (/^["'`]/.test(t) ? t.slice(1, -1) : t);
  if (a.tokens.length === b.tokens.length && a.tokens.every((t, i) => plain(t) === plain(b.tokens[i]!))) return [];
  const short = (...parts: string[]): boolean => parts.every((p) => p.length <= 60 && brackets(p)?.every((x) => x[1] >= 0));
  const ba = branch(a.code);
  const bb = branch(b.code);
  if (ba && bb && ba.cond !== bb.cond) {
    const more = extra(bb.cond, ba.cond);
    const less = more ? undefined : extra(ba.cond, bb.cond);
    if (more) return [{ text: `The check ${q(ba.cond)} ${more.op === 'and' ? 'now also needs' : 'is now also met by'} ${q(more.part)}.`, weight: 90 }];
    if (less) return [{ text: `The check ${q(bb.cond)} ${less.op === 'and' ? 'no longer needs' : 'is no longer met by'} ${q(less.part)}.`, weight: 92 }];
    const text = short(ba.cond, bb.cond) ? `The check ${q(ba.cond)} is now ${q(bb.cond)}.` : (partChange(a, b, 'a check') ?? 'A check changed.');
    return [{ text: text[0]!.toUpperCase() + text.slice(1), weight: 90 }];
  }
  const ra = /^return\s+(.+)$/.exec(a.code);
  const rb = /^return\s+(.+)$/.exec(b.code);
  if (ra && rb) {
    const part = short(ra[1]!, rb[1]!) ? undefined : partChange(a, b, b.inner ? 'the result of an inner function' : 'the result');
    const text = short(ra[1]!, rb[1]!) ? `${who(b)} now returns ${q(rb[1]!)} instead of ${q(ra[1]!)}.` : (part ?? (b.inner ? 'What an inner function returns changed.' : 'What it returns changed.'));
    return [{ text: text[0]!.toUpperCase() + text.slice(1), weight: b.inner ? 68 : 75 }];
  }
  const d = between(a.tokens, b.tokens);
  if (/^(?:const|let|var|final|auto|val)$/.test(d.now.join()) && d.was.length < 2) return [];
  const target = TARGET.exec(b.code);
  const before = TARGET.exec(a.code);
  if (d.was.length === 1 && d.now.length === 1) {
    const [was, now] = [d.was[0]!, d.now[0]!];
    if (isValue(was) && isValue(now)) {
      const key = /^[:=]$/.test(b.tokens[d.at - 1] ?? '') && isWord(b.tokens[d.at - 2]) ? b.tokens[d.at - 2]! : target && same(target[2]!, now) ? target[1]! : undefined;
      const texts = /^["'`]/.test(was) && /^["'`]/.test(now);
      if (key && was.length <= 40 && now.length <= 40) return [{ text: `${q(key)} went from ${was} to ${now}.`, weight: 72 }];
      if (texts) return [{ text: was.length <= 40 && now.length <= 40 ? `${textChange(was, now)} in ${q(b.code)}.` : `In ${q(key ?? b.code.replace(now, '…'))}, ${textChange(was, now)}.`, weight: 71 }];
      return [{ text: `${clip(was, 40)} became ${clip(now, 40)} in ${q(b.code)}.`, weight: 72 }];
    }
    if (isWord(was) && isWord(now) && b.tokens[d.at + 1] === '(') return [{ text: `It now calls ${q(now)} instead of ${q(was)}.`, weight: 62 }];
  }
  if (d.was.length === 0 && d.now.join() === 'await') return [{ text: `It now waits for ${q(a.code, 50)} to finish.`, weight: 70 }];
  if (d.now.length === 0 && d.was.join() === 'await') return [{ text: `It no longer waits for ${q(b.code, 50)} to finish.`, weight: 85 }];
  if (target && before?.[1] === target[1]) {
    const name = q(target[1]!, 40);
    const part = partChange(a, b, name);
    if (part) return [{ text: part, weight: 48 }];
    return [{ text: short(target[2]!) ? `${name} is now ${q(target[2]!)}.` : `How ${name} is worked out changed.`, weight: 45 }];
  }
  const where = q(b.code, 50);
  // A line named by a bare bracket or an operator says nothing about where it is.
  const part = target || /^“(?:[{[(]…[}\])]|[?:&|+\-*/=<>,.])/.test(where) ? undefined : partChange(a, b, where);
  return part ? [{ text: part, weight: 44 }] : [];
}

function similar(a: Line, b: Line): boolean {
  if (!!branch(a.code) !== !!branch(b.code) || /^return\b/.test(a.code) !== /^return\b/.test(b.code)) return false;
  const words = (l: Line): string[] => l.tokens.filter((t) => isWord(t) || isValue(t));
  const [wa, wb] = [words(a), words(b)];
  const left = [...wb];
  let shared = 0;
  for (const t of wa) {
    const i = left.indexOf(t);
    if (i < 0) continue;
    left.splice(i, 1);
    shared++;
  }
  return shared > 0 && (2 * shared) / (wa.length + wb.length) >= 0.5;
}

/** One local name replaced by another everywhere, and nothing else. */
function localRename(a: string[], b: string[]): [string, string] | undefined {
  if (a.length !== b.length) return undefined;
  let pair: [string, string] | undefined;
  let first = -1;
  let count = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!isWord(a[i]) || !isWord(b[i]) || a[i - 1] === '.' || (pair && (pair[0] !== a[i] || pair[1] !== b[i]))) return undefined;
    if (!pair) first = i;
    pair ??= [a[i]!, b[i]!];
    count++;
  }
  if (!pair || count < 2 || a.includes(pair[1]) || b.includes(pair[0])) return undefined;
  return ['=', ':=', 'of', 'in'].includes(a[first + 1] ?? '') ? pair : undefined;
}

function showLines(hunks: readonly Hunk[]): CodeLine[] {
  const out: CodeLine[] = [];
  for (const h of hunks) {
    const del = h.del.filter((l) => l.orig.trim());
    const ins = h.ins.filter((l) => l.orig.trim());
    const room = MAX_CODE - out.length;
    if (room < 1) break;
    const dels = Math.min(del.length, ins.length ? Math.max(Math.floor(room / 2), room - ins.length) : room);
    for (const l of del.slice(0, dels)) out.push({ sign: '-', text: l.orig });
    for (const l of ins.slice(0, room - dels)) out.push({ sign: '+', text: l.orig });
  }
  return dedent(out);
}

function dedent(lines: CodeLine[]): CodeLine[] {
  const text = lines.map((l) => l.text.replace(/\t/g, '  ').trimEnd());
  const indent = Math.min(...text.map((t) => t.length - t.trimStart().length));
  return lines.map((l, i) => ({ sign: l.sign, text: clip(text[i]!.slice(indent), 200) }));
}

/** The opening lines of something new. */
export function openingLines(lines: readonly string[]): CodeLine[] {
  const own = lines.filter((l) => l.trim());
  if (own.length === 0) return [];
  const code = dedent(own.slice(0, MAX_CODE).map((text) => ({ sign: '+', text })));
  return own.length > MAX_CODE ? [...code.slice(0, MAX_CODE - 1), { sign: ' ', text: `… ${own.length - MAX_CODE + 1} more lines` }] : code;
}

/** The other side of a check or a result when both sides of the hunk have exactly one. */
function only(del: Line[], ins: Line[], line: Line): Line | undefined {
  for (const is of [(l: Line): boolean => branch(l.code)?.word === 'if', (l: Line): boolean => /^return\s/.test(l.code)]) {
    if (!is(line) || del.filter(is).length !== 1) continue;
    const twins = ins.filter(is);
    if (twins.length === 1 && twins[0]!.inner === line.inner && depthOf(twins[0]!) === depthOf(line)) return twins[0];
  }
  return undefined;
}

const OPENS_FUNCTION = /=>\s*[{(]?$|\bfunc(?:tion)?\b.*\{$|^(?:async\s+)?def\b|\|[^|]*\|\s*\{$|^(?!.*\b(?:if|for|while|switch|catch|else|match|with)\b).*\)\s*(?:async\s*)?\{$/;

/** Finds the lines that belong to a function inside the symbol, by indentation. */
function markInner(lines: Line[]): void {
  const first = lines.find((l) => l.code);
  if (!first) return;
  const base = depthOf(first);
  let open: { depth: number; inner: boolean }[] = [];
  for (const l of lines) {
    if (!l.code) continue;
    const depth = depthOf(l);
    open = open.filter((x) => x.depth < depth);
    const inside = open.some((x) => x.inner);
    if (inside) l.inner = true;
    open.push({ depth, inner: depth > base && OPENS_FUNCTION.test(l.code) });
  }
}

/** The code lines of a function that did not exist before. */
export interface NewCode {
  name: string;
  code: ReadonlySet<string>;
}

export const newCode = (name: string, lines: readonly string[], file: string): NewCode => ({ name, code: new Set(read(lines, file).map((l) => l.code).filter(Boolean)) });

/** `fresh`: new functions that lines may have moved to. */
export function describeEdit(before: readonly string[], after: readonly string[], file: string, fresh: readonly NewCode[] = []): Edit {
  const a = read(before, file);
  const b = read(after, file);
  markInner(a);
  markInner(b);
  const flat = (ls: Line[]): string[] => {
    const toks = ls.flatMap((l) => l.allTokens);
    return HASH_COMMENTS.test(file) ? toks : toks.filter((t, i) => t !== ',' || !/^[)\]}]$/.test(toks[i + 1] ?? ''));
  };
  const [ta, tb] = [flat(a), flat(b)];
  // Where indentation is syntax, a moved block is not layout.
  const shape = (ls: Line[]): string => {
    const code = ls.filter((l) => l.code);
    return INDENTED.test(file) ? code.map((l) => depthOf(l) - depthOf(code[0]!)).join() : '';
  };
  const bare = (ls: readonly string[]): Line[] => ls.map((r) => ({ orig: r, code: r.trim(), tokens: [], allTokens: [] }));
  if (ta.join('\n') === tb.join('\n') && shape(a) === shape(b)) {
    return { facts: ['Only comments or layout changed.'], code: showLines(hunksOf(bare(before), bare(after)) ?? []), effect: 'layout' };
  }
  const ca = a.filter((l) => l.code);
  const cb = b.filter((l) => l.code);
  const hunks = hunksOf(ca, cb);
  if (!hunks) return { facts: ['It was largely rewritten.'], code: [], effect: 'other' };
  const renamed = localRename(ta, tb);
  if (renamed) return { facts: [`Only the local name ${q(renamed[0])} changed, to ${q(renamed[1])}.`], code: showLines(hunks), effect: 'layout' };

  // A line that only moved is neither new nor gone.
  const gone = new Map<string, number>();
  for (const h of hunks) for (const l of h.del) gone.set(l.code, (gone.get(l.code) ?? 0) + 1);
  const moved = new Map<string, number>();
  for (const h of hunks) {
    for (const l of h.ins) {
      const n = gone.get(l.code) ?? 0;
      if (n === 0) continue;
      gone.set(l.code, n - 1);
      moved.set(l.code, (moved.get(l.code) ?? 0) + 1);
    }
  }
  const settle = (lines: Line[], left: Map<string, number>): Line[] =>
    lines.filter((l) => {
      const n = left.get(l.code) ?? 0;
      if (n > 0) left.set(l.code, n - 1);
      return n === 0;
    });
  const [movedOut, movedIn] = [new Map(moved), new Map(moved)];
  // One line in common is chance; lines as short as `return;` prove nothing.
  const lost = [...gone].flatMap(([code, n]) => (n > 0 && code.length >= 8 ? [code] : []));
  const shared = (f: NewCode): number => lost.filter((c) => f.code.has(c)).length;
  const home = fresh.filter((f) => shared(f) >= 2).sort((x, y) => shared(y) - shared(x))[0];

  // `return f()` that became `const x = f(); … return x` still gives back the same thing.
  const added = hunks.flatMap((h) => h.ins);
  const kept = (l: Line): boolean => {
    const value = /^return\s+([^;]{4,})/.exec(l.code)?.[1];
    return value !== undefined && added.some((x) => !/^return\b/.test(x.code) && x.code.includes(value));
  };
  const stored = hunks.some((h) => h.del.some(kept));

  // What the new code still returns, so a ternary that keeps `0` does not lose it.
  const still = new Set(
    cb.flatMap((l) => {
      const value = /^return\s+(.+)$/.exec(l.code)?.[1]?.replace(/;$/, '');
      return value ? [value, ...value.split(/\s*[?:]\s*/)] : [];
    }),
  );
  const [textA, textB] = [ca, cb].map((ls) => ls.map((l) => l.code).join('\n'));
  const found: (Fact & { hunk: number })[] = [];
  hunks.forEach((h, hunk) => {
    const del = settle(h.del, movedOut).filter((l) => !home?.code.has(l.code));
    let ins = settle(h.ins, movedIn);
    const rest: Line[] = [];
    const facts: Fact[] = [];
    for (const d of del) {
      if (kept(d)) continue;
      const twin = ins.find((x) => similar(d, x)) ?? only(del, ins, d);
      if (!twin) {
        rest.push(d);
        continue;
      }
      ins = ins.filter((x) => x !== twin);
      facts.push(...rewritten(d, twin));
    }
    facts.push(...oneSided(rest, false, still, textB), ...oneSided(ins.filter((l) => !(stored && /^return\s+[\w$]+;?$/.test(l.code))), true, new Set(), textA));
    found.push(...facts.map((f) => ({ ...f, hunk })));
  });
  if (found.length === 0 && moved.size && hunks.every((h) => [...h.del, ...h.ins].every((l) => moved.has(l.code)))) found.push({ text: 'The same lines run in a different order.', weight: 70, hunk: 0 });
  // Moving code to a new function changes nothing by itself.
  const behaviour = found.some((f) => f.weight >= 70);
  if (home) found.push({ text: `Part of its code moved to the new “${home.name}”.`, weight: 95, hunk: hunks.findIndex((h) => h.del.some((l) => home.code.has(l.code))) });
  found.sort((x, y) => y.weight - x.weight);
  const facts = [...new Set(found.map((f) => f.text))].slice(0, MAX_FACTS);
  const first = [...new Set(found.map((f) => f.hunk))].map((i) => hunks[i]!);
  return {
    facts,
    code: showLines([...first, ...hunks.filter((h) => !first.includes(h))]),
    effect: behaviour ? 'behaviour' : 'other',
  };
}

interface Param {
  name: string;
  text: string;
  canOmit: boolean;
}

/** Splits `(a: A, b = 1): R` into its parameters and what follows. */
function parameters(signature: string, file: string): { params: Param[]; result: string } | undefined {
  const start = signature.indexOf('(');
  // What stands before the first bracket must be a name, not a statement.
  if (start < 0 || /[;{\n]/.test(signature.slice(0, start))) return undefined;
  const parts: string[] = [''];
  let depth = 0;
  let end = -1;
  const dart = /\.dart$/i.test(file);
  for (let i = start; i < signature.length; i++) {
    const c = signature[i]!;
    const group = dart && depth === 1 && /[{}[\]]/.test(c);
    if (c === '>' && /[=-]/.test(signature[i - 1]!)) {
      parts[parts.length - 1] += c;
      continue;
    }
    if (/[([{<]/.test(c) && !group && depth++ === 0) continue;
    if (/[)\]}>]/.test(c) && !group && --depth === 0) {
      end = i;
      break;
    }
    if (c === ',' && depth === 1) parts.push('');
    else if (!group) parts[parts.length - 1] += c;
  }
  if (end < 0) return undefined;
  const params = parts
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p && !/^(?:&?(?:mut )?self|cls|void|\*|\/)$/.test(p))
    .map((text): Param => {
      const bare = text.replace(/\s*(?:=(?!>)).*$/, '');
      const typed = /^(?:(?:public|private|protected|readonly|mut)\s+)*([*.&]*[\p{L}_$][\p{L}\p{N}_$]*)\??\s*:/u.exec(bare)?.[1];
      const name = typed ?? (/\.go$/i.test(file) ? bare.split(' ')[0]! : (/([\p{L}_$][\p{L}\p{N}_$]*)\W*$/u.exec(bare)?.[1] ?? bare));
      return { name: name.replace(/^[*.&]+/, ''), text, canOmit: /^[^:]*\?\s*(:|$)|=(?!>)|^\.\.\.|^\*/.test(text) || (dart && !/\brequired\b/.test(text) && /[{[]/.test(signature)) };
    });
  return { params, result: signature.slice(end + 1).replace(/^\s*(?::|->)\s*/, '').replace(/\s*[{:]\s*$/, '').trim() };
}

/** What changed between two signatures, as facts that start with "It ". Empty when it cannot tell. */
export function describeSignature(before: string, after: string, file: string): string[] {
  const a = parameters(before, file);
  const b = parameters(after, file);
  if (!a || !b) return [];
  const names = (ps: Param[]): string => ps.map((p) => q(p.name)).join(', ');
  const added = b.params.filter((p) => !a.params.some((x) => x.name === p.name));
  const gone = a.params.filter((p) => !b.params.some((x) => x.name === p.name));
  const out: string[] = [];
  if (added.length === 1 && gone.length === 1 && a.params.indexOf(gone[0]!) === b.params.indexOf(added[0]!)) {
    out.push(`It now takes ${q(added[0]!.text)} in place of ${q(gone[0]!.text)}.`);
  } else {
    const must = added.filter((p) => !p.canOmit);
    const may = added.filter((p) => p.canOmit);
    if (must.length) out.push(`It now also needs ${names(must)} from its callers.`);
    if (may.length) out.push(`It now also accepts ${names(may)}, which callers may leave out.`);
    if (gone.length) out.push(`It no longer takes ${names(gone)}.`);
  }
  for (const p of b.params) {
    const was = a.params.find((x) => x.name === p.name);
    if (was && was.text !== p.text && q(was.text) !== q(p.text)) out.push(was.text.length <= 60 && p.text.length <= 60 ? `Its parameter ${q(was.text)} is now ${q(p.text)}.` : `Its parameter ${q(p.name)} takes a different type.`);
  }
  const common = (ps: Param[], other: Param[]): string => ps.filter((p) => other.some((x) => x.name === p.name)).map((p) => p.name).join();
  if (common(a.params, b.params) !== common(b.params, a.params)) out.push('It takes its parameters in a different order.');
  if (a.result !== b.result && !(a.result && b.result && q(a.result) === q(b.result))) out.push(a.result && b.result ? `It now gives back ${q(b.result)} instead of ${q(a.result)}.` : b.result ? `It now says it gives back ${q(b.result)}.` : `It no longer says it gives back ${q(a.result)}.`);
  return out;
}
