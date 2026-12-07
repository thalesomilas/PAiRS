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
  /** What the inner function is called, as a phrase ("“go”"); unset when nothing names it. */
  label?: string;
  /** For an `if`: the statement it guards (same line, or the next deeper one). */
  guard?: string;
  /** The statement goes on in the deeper lines below, so this line is only its start. */
  goes?: boolean;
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

// No prototype, so a word like `constructor` is not taken for a bracket.
const CLOSES: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, { '(': ')', '[': ']', '{': '}' });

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
  if (cut) s = elide(s, cut[0], -1, max);
  while (s.length > max) {
    const pairs = (brackets(s) ?? []).filter(([o, c]) => c - o > 2 && !/(?:^|, )…$/.test(s.slice(o + 1, c)));
    const deepest = Math.max(...pairs.map((p) => p[2]));
    const at = pairs.filter((p) => p[2] === deepest).sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    if (!at) break;
    s = elide(s, at[0], at[1], max);
  }
  return closed(clip(s, max));
}

/** `s` with what is inside the bracket at `open` cut; a call keeps a short first argument (a string or a name) when the result still fits. */
function elide(s: string, open: number, close: number, max: number): string {
  const tail = close < 0 ? CLOSES[s[open]!]! : s.slice(close);
  const plain = `${s.slice(0, open + 1)}…${tail}`;
  if (s[open] !== '(') return plain;
  const arg = /^\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[\p{L}_$][\p{L}\p{N}_$]*)\s*,/u.exec(s.slice(open + 1, close < 0 ? undefined : close))?.[1];
  const kept = arg && arg.length <= 30 ? `${s.slice(0, open + 1)}${arg}, …${tail}` : '';
  return kept && kept.length <= max ? kept : plain;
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

const NULLS = /^(?:null|undefined|None|nil|nullptr|NULL)$/;
const LITERAL = /^(?:-?\d[\w.]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$\\]*`|true|false|True|False)$/;
const NOT_OPERANDS = new Set(['new', 'typeof', 'await', 'not', 'is', 'in', 'instanceof', 'delete', 'void', 'yield', 'lambda', 'and', 'or']);
const WORD = /^[\p{L}_$][\p{L}\p{N}_$]*/u;
const COMPARE = new Map([['==', 'is'], ['===', 'is'], ['!=', 'is not'], ['!==', 'is not'], ['<', 'is less than'], ['>', 'is more than'], ['<=', 'is at most'], ['>=', 'is at least']]);
const TURNED = new Map([['<', '>'], ['>', '<'], ['<=', '>='], ['>=', '<=']]);
const OPPOSITE = new Map([['==', '!='], ['===', '!=='], ['!=', '=='], ['!==', '===']]);

/** Index of the bracket that closes the one at `at`, or -1. */
function closeOf(s: string, at: number): number {
  let depth = 0;
  for (const m of s.slice(at).matchAll(TOKEN)) {
    if (m[0] in CLOSES) depth++;
    else if ((m[0] === ')' || m[0] === ']' || m[0] === '}') && --depth === 0) return at + m.index;
  }
  return -1;
}

/** The tokens outside any bracket, with their offsets; null when the brackets do not pair up. */
function topTokens(s: string): { t: string; i: number }[] | null {
  const out: { t: string; i: number }[] = [];
  let depth = 0;
  for (const m of s.matchAll(TOKEN)) {
    const t = m[0];
    if (t in CLOSES) depth++;
    else if (t === ')' || t === ']' || t === '}') {
      if (--depth < 0) return null;
    } else if (depth === 0) out.push({ t, i: m.index });
  }
  return depth === 0 ? out : null;
}

const wrapped = (s: string): boolean => s[0] === '(' && closeOf(s, 0) === s.length - 1;
function unparen(s: string): string {
  let t = s.trim();
  while (wrapped(t)) t = t.slice(1, -1).trim();
  return t;
}

/** A name, a dotted path, a short call or index on one, or a literal. */
function isAtom(s: string): boolean {
  if (!s || s.length > 40) return false;
  if (LITERAL.test(s)) return true;
  const head = WORD.exec(s)?.[0];
  if (!head || NOT_OPERANDS.has(head)) return false;
  let i = head.length;
  while (i < s.length) {
    if (s[i] === '(' || s[i] === '[') {
      const end = closeOf(s, i);
      // A lambda or an assignment inside is more than a name.
      if (end < 0 || /=>|;|\blambda\b|\bfunction\b|(?<![=!<>+\-*/%&|^])=(?!=)/.test(s.slice(i + 1, end))) return false;
      i = end + 1;
    } else {
      const seg = /^(?:\?\.|\.|::|->)[\p{L}_$][\p{L}\p{N}_$]*/u.exec(s.slice(i))?.[0];
      if (!seg) return false;
      i += seg.length;
    }
  }
  return true;
}

/** `x.isEmpty()`, `x.is_empty()`, `x.empty()`, `x.isNotEmpty`. */
function emptiness(s: string): { of: string; empty: boolean } | undefined {
  const m = /^(.+?)(?:\.|->)(?:(isEmpty)(?:\(\))?|(isNotEmpty)(?:\(\))?|is_empty\(\)|empty\(\)|empty\?)$/.exec(s);
  return m && isAtom(m[1]!) ? { of: m[1]!, empty: !m[3] } : undefined;
}
/** `x.length`, `x.len()`, `len(x)`: what is measured. */
const lengthOf = (s: string): string | undefined => {
  const of = /^(.+)\.(?:length|len\(\)|length\(\))$/.exec(s)?.[1] ?? /^len\((.+)\)$/.exec(s)?.[1];
  return of && isAtom(of) ? of : undefined;
};

/** One test as words, or undefined when it is not one of the plain kinds. */
function partWords(raw: string, strict: boolean): string | undefined {
  let s = unparen(raw);
  let toks = topTokens(s);
  if (!toks) return undefined;
  let neg = false;
  let bracketed = false;
  if (toks[0]?.i === 0 && (toks[0].t === '!' || toks[0].t === 'not')) {
    neg = true;
    const rest = s.slice(toks[0].t.length).trim();
    bracketed = wrapped(rest);
    s = unparen(rest);
    toks = topTokens(s);
    if (!toks) return undefined;
  }
  const say = (x: string, what: string, no: boolean): string => `“${x}” is ${no ? 'not ' : ''}${what}`;
  const ops = toks.filter((x) => COMPARE.has(x.t) || x.t === 'is');
  if (ops.length === 0) {
    const e = emptiness(s);
    if (e) return say(e.of, 'empty', e.empty === neg);
    const len = lengthOf(s);
    if (len) return say(len, 'empty', !neg);
    return neg && isAtom(s) && !LITERAL.test(s) && !NULLS.test(s) ? `“${s}” is false${strict ? '' : ' or empty'}` : undefined;
  }
  // `!a == b` is not the opposite of `a == b`.
  if (ops.length > 1 || (neg && !bracketed)) return undefined;
  const op = ops[0]!;
  let [lhs, rhs] = [s.slice(0, op.i).trim(), s.slice(op.i + op.t.length).trim()];
  let word = op.t;
  if (word === 'is' && /^not\s/.test(rhs)) [word, rhs] = ['is not', rhs.slice(3).trim()];
  if (!isAtom(lhs) || !isAtom(rhs)) return undefined;
  const nulls = [NULLS.test(lhs), NULLS.test(rhs)];
  if (nulls[0] && nulls[1]) return undefined;
  if (nulls[0] || nulls[1]) {
    const subject = nulls[0] ? rhs : lhs;
    const equal = ['==', '===', 'is'].includes(word);
    return LITERAL.test(subject) || (!equal && !['!=', '!==', 'is not'].includes(word)) ? undefined : say(subject, 'missing', equal === neg);
  }
  if (word === 'is' || word === 'is not') return undefined;
  const size = lengthOf(lhs);
  if (size && /^\d+$/.test(rhs)) {
    const n = Number(rhs);
    const empty = { '==': n === 0, '===': n === 0, '<=': n === 0, '<': n === 1 }[word];
    const full = { '!=': n === 0, '!==': n === 0, '>': n === 0, '>=': n === 1 }[word];
    if (empty !== undefined || full !== undefined) {
      if (empty || full) return say(size, 'empty', Boolean(empty) === neg);
    }
  }
  if (neg) {
    word = OPPOSITE.get(word) ?? '';
    if (!word) return undefined;
  }
  if (LITERAL.test(lhs) && !LITERAL.test(rhs)) [lhs, rhs, word] = [rhs, lhs, TURNED.get(word) ?? word];
  if (LITERAL.test(lhs)) return undefined;
  return `“${lhs}” ${COMPARE.get(word)} ${LITERAL.test(rhs) ? rhs : `“${rhs}”`}`;
}

/** A condition in plain words, with how many parts it has; undefined unless every part is plain. */
function wordsOf(cond: string, file: string): { text: string; parts: number; or: boolean } | undefined {
  const s = unparen(cond);
  const toks = topTokens(s);
  if (!toks) return undefined;
  const joins = toks.filter((x, k) => /^(?:&&|\|\||and|or)$/.test(x.t) && !/^(?:\.|\?\.|::|->)$/.test(toks[k - 1]?.t ?? ''));
  const word = (t: string): 'and' | 'or' => (t === '&&' || t === 'and' ? 'and' : 'or');
  if (joins.length > 2 || new Set(joins.map((j) => word(j.t))).size > 1) return undefined;
  const parts: string[] = [];
  let from = 0;
  for (const j of joins) {
    parts.push(s.slice(from, j.i));
    from = j.i + j.t.length;
  }
  parts.push(s.slice(from));
  const strict = /\.(?:go|rs|java|dart)$/i.test(file);
  const said = parts.map((p) => partWords(p, strict));
  const or = joins[0] !== undefined && word(joins[0].t) === 'or';
  return said.every((x) => x !== undefined) ? { text: said.join(or ? ' or ' : ' and '), parts: parts.length, or } : undefined;
}

/** A condition in plain words (“a” is missing and “b” is empty); undefined when it is not made of simple tests. */
export const inWords = (cond: string, file: string): string | undefined => wordsOf(cond, file)?.text;

/** `!x` next to `x` (or `not x`): the check without its negation. */
function opposite(a: string, b: string): string | undefined {
  const flipOf = (neg: string, pos: string): string | undefined => {
    const rest = /^(?:!|not\s+)\s*(.+)$/.exec(neg.trim())?.[1]?.trim();
    if (!rest) return undefined;
    return (wrapped(rest) ? unparen(rest) === unparen(pos) : isAtom(rest) && rest === pos.trim()) ? unparen(pos) : undefined;
  };
  return flipOf(a, b) ?? flipOf(b, a);
}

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
const phraseOf = (l: Line): string => l.label ?? 'an inner function';
const who = (l: Line): string => (l.inner ? phraseOf(l)[0]!.toUpperCase() + phraseOf(l).slice(1) : 'It');

/** What a message says, cut to the readable words: `Saved ${path}` becomes `Saved …`. */
function logMessage(code: string): string | undefined {
  const toks = [...code.matchAll(TOKEN)].map((m) => m[0]);
  let depth = 0;
  for (const [i, t] of toks.entries()) {
    if (t in CLOSES) depth++;
    else if (t === ')' || t === ']' || t === '}') depth--;
    else if (depth === 1 && /^["'`]/.test(t) && t.length > 2) {
      const text = t
        .slice(1, -1)
        .replace(/\$\{[^}]*\}|\{[^{}]*\}|%[-+# 0]*\d*(?:\.\d+)?[a-zA-Z]/g, '…')
        .replace(/\\[nrt]/g, ' ')
        .replace(/\\(.)/g, '$1')
        .replace(/\s+/g, ' ')
        .replace(/…(?:\s*…)+/g, '…')
        .trim();
      // `'Saved ' + path` goes on after the text.
      const full = toks[i + 1] === '+' && !text.endsWith('…') ? `${text} …` : text;
      return (text.match(/\p{L}/gu)?.length ?? 0) >= 4 ? `“${clip(full)}”` : undefined;
    }
  }
  return undefined;
}

/** Facts about lines that only exist on one side. */
function oneSided(lines: Line[], now: boolean, file: string, still: ReadonlySet<string> = new Set(), other = ''): Fact[] {
  const out: Fact[] = [];
  const it = now ? 'now' : 'no longer';
  // A call the other side still has, only moved or reflowed, did not come or go.
  const fresh = (call: string | undefined): string | undefined => (call && !other.includes(call.replace(/;$/, '')) ? call : undefined);
  // Behaviour that went away outranks behaviour that came.
  const up = now ? 0 : 5;
  /** Conditions of the new (or gone) branches around the current line. */
  let around: { depth: number; cond: string }[] = [];
  // Calls of one name told once, with how many more there are.
  const runs = new Map<string, { fact: Fact; call: string; who: string; n: number }>();
  /** " when …": plain words where every test is simple, else the code; long nested conditions name only the innermost. */
  const when = (conds: string[]): string => {
    const said = conds.map((x) => wordsOf(x, file));
    const plain = said.every((w) => w && w.text.length <= 80 && (conds.length === 1 || !w.or)) && said.reduce((n, w) => n + w!.parts, 0) <= 3;
    const each = conds.map((x, i) => (plain ? said[i]!.text : q(x)));
    const all = each.join(' and ');
    return conds.length > 1 && all.length > 90 ? ` in some cases, when ${each.at(-1)}` : ` when ${all}`;
  };
  lines.forEach((l, i) => {
    const c = l.code;
    const depth = depthOf(l);
    around = around.filter((x) => x.depth < depth);
    const b = branch(c);
    if (b?.word === 'if') {
      const next = lines[i + 1] && depthOf(lines[i + 1]!) > depth ? lines[i + 1]!.code : '';
      // `start() else clear()` on one line: the first part is what this branch does.
      const body = (b.rest || next).replace(/\s+else\b.*$/, '');
      const conds = when([...around.map((x) => x.cond), b.cond].slice(-2));
      const leave = leaving(body);
      const call = LOG.test(body) ? undefined : fresh(callOf(body));
      // A branch that only holds another one is told with it; `if (x) return x` says nothing more than the value.
      if (leave && leave.value === b.cond) {
        // nothing to add
      } else if (leave && !now && leave.value && /\breturn\s+[\w.$]+\(/.test(other)) {
        // The other side returns a call's result, which may be the same value.
      } else if (leave) out.push({ text: `${who(l)} ${now ? leave.now : leave.gone}${conds}.`, weight: 80 + up });
      else if (call) out.push({ text: `${who(l)} ${it} runs ${q(call, 50)}${conds}.`, weight: 64 + up });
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
      // `return {` that goes on over the next lines still returns.
      if (!now && /^return\b.*[{[(,]$/m.test(other)) return;
      out.push({ text: `${who(l)} ${now ? 'can now return' : 'no longer returns'} ${val(result[1]!, 50)}.`, weight: 58 + up });
      return;
    }
    if (LOG.test(c)) {
      const msg = logMessage(c);
      const verb = /^(?:print|puts|debugPrint|fmt\.Print|System\.out)/.test(c) ? 'prints' : 'logs';
      out.push({ text: msg ? `It ${it} ${verb} ${msg}.` : `It ${it} prints or logs a message.`, weight: 20 });
      return;
    }
    // Part of a longer expression, not a step of its own.
    if (/^[?:.+|&]/.test(lines[i + 1]?.code ?? '') || /[,([=]\s*$|[*/%?&|+-]\s*$/.test(lines[i - 1]?.orig ?? '') || CARRIES_ON.test(l.orig)) return;
    const call = fresh(callOf(c));
    if (!call) return;
    const key = `${who(l)}|${CALL.exec(call)?.[1] ?? call}`;
    const seen = runs.get(key);
    if (seen) seen.n++;
    else {
      const fact = { text: '', weight: 40 + up };
      runs.set(key, { fact, call, who: who(l), n: 1 });
      out.push(fact);
    }
  });
  for (const r of runs.values()) r.fact.text = `${r.who} ${it} runs ${q(r.call, 50)}${r.n > 1 ? ` and ${r.n - 1} more like it` : ''}.`;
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

/** The bracket around token `at`, as a token index, or -1. */
function openAround(tokens: string[], at: number): number {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (t === ')' || t === ']' || t === '}') depth++;
    else if (t in CLOSES && depth-- === 0) return i;
  }
  return -1;
}

/** The call whose arguments hold token `at`; undefined inside an object, a list or plain brackets. */
function callAround(tokens: string[], at: number): string | undefined {
  const i = openAround(tokens, at);
  return tokens[i] === '(' && isWord(tokens[i - 1]) && !NOT_CALLS.has(tokens[i - 1]!) ? tokens[i - 1] : undefined;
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
function partChange(a: Line, b: Line, where: string, ofLine = false): string | undefined {
  const d = between(a.tokens, b.tokens);
  const was = textOf(a.code, d.at, d.was.length);
  const now = textOf(b.code, d.at, d.now.length);
  if (!(brackets(was)?.every((x) => x[1] >= 0) && brackets(now)?.every((x) => x[1] >= 0))) return undefined;
  if (!was || !now) {
    const part = was || now;
    if (noComma(part).length > 50 || /^[:.]\s/.test(part) || !/[\p{L}\d]/u.test(part)) return undefined;
    // A piece that starts or ends on an operator is half of something.
    const edge = noComma(part).trim();
    if (/^[+\-*/%&|^?:=<>]/.test(edge) || /[+\-*/%&|^?:=<>]$/.test(edge) || /^(?:const|let|var|final|auto|val|async|await|new|static|export)$/.test(edge)) return undefined;
    const step = /^;|;$/.test(part) ? callOf(part.replace(/^;\s*/, '')) : undefined;
    if (step) return `It ${now ? 'now' : 'no longer'} runs ${q(step)}.`;
    // `{this.recorder}` declares a parameter; it is not passed.
    const call = /^,|,$/.test(part) && !/^\{?this\./.test(noComma(part)) ? callAround(b.tokens, d.at) : undefined;
    if (call) return `It ${now ? 'now also passes' : 'no longer passes'} ${q(noComma(part))} to ${q(call)}.`;
    // A line that holds the part itself does not say where it is; a list of names can still be told.
    if (ofLine) return /^[\w$.]+(?:\s*,\s*[\w$.]+)+$/.test(b.code) && /^[\w$.]+(?:\s*,\s*[\w$.]+)*$/.test(noComma(part)) ? `It ${now ? 'now also lists' : 'no longer lists'} ${q(noComma(part))}.` : undefined;
    return `${where} ${now ? 'now also has' : 'no longer has'} ${q(noComma(part))}.`;
  }
  // A part that starts or ends on an operator is half of something.
  if ([was, now].some((t) => /^[+\-*/%&|^?:=<>!.]|[+\-*/%&|^?:=<>!.]$/.test(t.trim()))) return undefined;
  // A lone operator or bracket says nothing without its surroundings.
  // The whole line swapped for another is a rewrite, not a part that differs.
  if (was.length >= a.code.length - 1 || now.length >= b.code.length - 1) return undefined;
  if (was.length > 45 || now.length > 45 || !/[\p{L}\d]/u.test(was) || !/[\p{L}\d]/u.test(now)) return undefined;
  // Two changes on one line, or only `const` for `let`.
  if (/^[,:]|,\s/.test(was.replace(/\(.*\)/, '')) || /^[,:]|,\s/.test(now.replace(/\(.*\)/, '')) || /^(?:const|let|var|final|auto|val)$/.test(now)) return undefined;
  return `${q(was)} became ${q(now)} in ${where}.`;
}

const noComma = (s: string): string => s.replace(/^,\s*|\s*,$/g, '');
const TARGET = /^(?:(?:export|const|let|var|final|static|readonly|private|public|protected|auto|val|mut)\s+)*([\p{L}_$][\p{L}\p{N}_$.]*)\s*(?::[^=]*?(?==))?\s*(?:=(?![=>])|:)\s*(.+)$/u;

/** What the two sides have as a whole, so one line is not judged alone. */
interface Around {
  before: ReadonlySet<string>;
  after: ReadonlySet<string>;
  /** Code of every line that came or went. */
  added: readonly string[];
  removed: readonly string[];
}

/** Names that are called on a line (`go(`, not `if (` or a declaration). */
function callsOf(tokens: string[]): Set<string> {
  return new Set(tokens.filter((t, i) => isWord(t) && tokens[i + 1] === '(' && !NOT_CALLS.has(t) && !/^(?:function|def|fn|func|class)$/.test(tokens[i - 1] ?? '')));
}

/** The words of a name, to tell `parseChartCategory` is close to `chartCategoryOf`. */
const partsOf = (name: string): string[] => name.split(/(?=[A-Z])|_/).map((w) => w.toLowerCase()).filter((w) => w.length > 2);

/** One call replaced by another on a line: [was, now]. */
function swappedCall(a: string[], b: string[]): [string, string] | undefined {
  const [before, after] = [callsOf(a), callsOf(b)];
  const gone = [...before].filter((c) => !after.has(c));
  const added = [...after].filter((c) => !before.has(c));
  if (gone.length !== 1) return undefined;
  const near = added.filter((c) => partsOf(c).some((w) => partsOf(gone[0]!).includes(w)));
  const pick = near.length === 1 ? near[0] : added.length === 1 ? added[0] : undefined;
  return pick ? [gone[0]!, pick] : undefined;
}

/** `go(a, true)` that became `go(a, false)`: one argument for another, whole on both sides. */
function argSwap(a: Line, b: Line, d: { was: string[]; now: string[]; at: number }): Fact[] {
  const after = b.tokens[d.at + d.now.length];
  if (!d.was.length || !d.now.length || !/^[(,]$/.test(b.tokens[d.at - 1] ?? '') || !/^[),]$/.test(after ?? '')) return [];
  const call = callAround(b.tokens, d.at);
  if (!call) return [];
  const open = openAround(b.tokens, d.at);
  const [was, now] = [textOf(a.code, d.at, d.was.length), textOf(b.code, d.at, d.now.length)];
  const whole = (t: string): boolean => t.length <= 40 && (topTokens(t)?.every((x) => x.t !== ',') ?? false);
  if (!whole(was) || !whole(now)) return [];
  // `(a, b) => …` takes parameters, it does not call anything.
  let depth = 0;
  for (let i = open; i < b.tokens.length; i++) {
    if (b.tokens[i]! in CLOSES) depth++;
    else if (/^[)\]}]$/.test(b.tokens[i]!) && --depth === 0) {
      if (b.tokens[i + 1] === '=>') return [];
      break;
    }
  }
  const v = (t: string): string => (LITERAL.test(t) || NULLS.test(t) ? t : `“${t}”`);
  return [{ text: `It now passes ${v(now)} instead of ${v(was)} to ${q(call)}.`, weight: 72 }];
}

/** Two or three plain values on one line swapped: each is told on its own. */
function valueSwaps(a: Line, b: Line): Fact[] {
  if (a.tokens.length !== b.tokens.length) return [];
  const at = b.tokens.flatMap((t, i) => (t === a.tokens[i] ? [] : [i]));
  if (at.length < 2 || at.length > 3 || at.some((i, k) => k > 0 && i - at[k - 1]! < 2)) return [];
  const out: Fact[] = [];
  for (const i of at) {
    const [was, now] = [a.tokens[i]!, b.tokens[i]!];
    // A path such as `FontWeight.w700` is one value.
    let from = i;
    while (b.tokens[from - 1] === '.' && isWord(b.tokens[from - 2])) from -= 2;
    const key = b.tokens[from - 2];
    if (!/^[:=]$/.test(b.tokens[from - 1] ?? '') || !isWord(key) || !(isValue(now) ? isValue(was) : isWord(now) && isWord(was) && b.tokens[i + 1] !== '(')) return [];
    const [x, y] = [a.tokens.slice(from, i + 1).join(''), b.tokens.slice(from, i + 1).join('')];
    if (x.length > 40 || y.length > 40) return [];
    out.push({ text: `${q(key!)} went from ${isValue(was) ? x : `“${x}”`} to ${isValue(now) ? y : `“${y}”`}.`, weight: 72 });
  }
  return out;
}

/** One name replaced by another that only differs by a number or underscore: a rename, nothing to tell. */
const sameStem = (x: string, y: string): boolean => {
  const stem = (n: string): string => n.replace(/^_+|[\d_]+$/g, '');
  return isWord(x) && isWord(y) && x !== y && /[a-z]/.test(stem(x)) && stem(x) === stem(y);
};

/** Facts about one line that became another. */
function rewritten(a: Line, b: Line, all: Around): Fact[] {
  if (same(a.code, b.code) || isHeader(b.code) || isHeader(a.code)) return [];
  // The head of a function is told by its signature.
  if ([a, b].every((l) => FN_ASSIGNED.test(l.code) || FN_DECLARED.test(l.code))) return [];
  // Only the kind of quote changed.
  const plain = (t: string): string => (/^["'`]/.test(t) ? t.slice(1, -1) : t);
  if (a.tokens.length === b.tokens.length && a.tokens.every((t, i) => plain(t) === plain(b.tokens[i]!))) return [];
  const d = between(a.tokens, b.tokens);
  // A local or a parameter renamed everywhere says nothing.
  const [x, y] = [d.was[0] ?? '', d.now[0] ?? ''];
  // A leading underscore only marks a name as unused.
  const unused = d.was.length === 1 && d.now.length === 1 && isWord(x) && x !== y && x.replace(/^_+/, '') === y.replace(/^_+/, '');
  if (unused || (d.was.length === 1 && d.now.length === 1 && sameStem(x, y) && b.tokens[d.at + 1] !== '(' && b.tokens[d.at - 1] !== '.' && !all.after.has(x) && !all.before.has(y))) return [];
  const short = (...parts: string[]): boolean => parts.every((p) => p.length <= 60 && brackets(p)?.every((x) => x[1] >= 0));
  const ba = branch(a.code);
  const bb = branch(b.code);
  if (ba && bb && ba.cond !== bb.cond) {
    const flip = opposite(ba.cond, bb.cond);
    if (flip) return [{ text: `The check ${q(flip)} is now the other way round.`, weight: 90 }];
    // The dropped or added part may only have moved to another line.
    const more = extra(bb.cond, ba.cond);
    const less = more ? undefined : extra(ba.cond, bb.cond);
    const moved = (part: string | undefined, lines: readonly string[], own: string): boolean => {
      const word = part && new RegExp(`(?<![\\w$])${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`);
      return !!word && lines.some((l) => l !== own && word.test(l));
    };
    if (more && !moved(more.part, all.removed, a.code)) return [{ text: `The check ${q(ba.cond)} ${more.op === 'and' ? 'now also needs' : 'is now also met by'} ${q(more.part)}.`, weight: 90 }];
    if (less && !moved(less.part, all.added, b.code)) return [{ text: `The check ${q(bb.cond)} ${less.op === 'and' ? 'no longer needs' : 'is no longer met by'} ${q(less.part)}.`, weight: 92 }];
    if (more || less) return [];
    const text = short(ba.cond, bb.cond) ? `The check ${q(ba.cond)} is now ${q(bb.cond)}.` : (partChange(a, b, 'a check') ?? 'A check changed.');
    return [{ text: text[0]!.toUpperCase() + text.slice(1), weight: 90 }];
  }
  const ra = /^return\s+(.+)$/.exec(a.code);
  const rb = /^return\s+(.+)$/.exec(b.code);
  if (ra && rb) {
    const fits = short(ra[1]!, rb[1]!);
    const part = fits ? undefined : partChange(a, b, b.inner ? `the result of ${phraseOf(b)}` : 'the result');
    // Entries added to a returned list or object.
    const open = d.was.length === 0 ? openAround(b.tokens, d.at) : -1;
    const item = open >= 0 && /^[[{]$/.test(b.tokens[open]!) ? noComma(textOf(b.code, d.at, d.now.length)) : '';
    const entry = item && item.length <= 50 && /\p{L}/u.test(item) && !/^[+\-*/%&|^?:=<>]|[+\-*/%&|^?:=<>]$/.test(item) && brackets(item)?.every((x) => x[1] >= 0) ? `${who(b)} now also returns ${q(item)}.` : undefined;
    const text = fits ? `${who(b)} now returns ${q(rb[1]!)} instead of ${q(ra[1]!)}.` : (entry ?? part ?? (b.inner ? `What ${phraseOf(b)} returns changed.` : 'What it returns changed.'));
    return [{ text: text[0]!.toUpperCase() + text.slice(1), weight: b.inner ? 68 : 75 }];
  }
  if (/^(?:const|let|var|final|auto|val)$/.test(d.now.join()) && d.was.length < 2) return [];
  const swap = argSwap(a, b, d);
  if (swap.length) return swap;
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
  const swaps = valueSwaps(a, b);
  if (swaps.length) return swaps;
  if (target && before?.[1] === target[1]) {
    // The old value went on over more lines, so only its first line is here to compare.
    if (a.goes && !b.goes) return [];
    // The same value is still worked out, with another call.
    const calls = d.was.length ? swappedCall(a.tokens, b.tokens) : undefined;
    if (calls) return [{ text: `It now calls ${q(calls[1])} instead of ${q(calls[0])}.`, weight: 62 }];
    const name = q(target[1]!, 40);
    const part = partChange(a, b, name);
    if (part) return [{ text: part, weight: 48 }];
    // The old value whole inside a call: `home: A()` became `home: Wrap(child: A())`.
    const [old, cur] = [before[2]!.replace(/[;,]$/, ''), target[2]!.replace(/[;,]$/, '')];
    const cut = cur.indexOf(old);
    const wrap = cut > 0 ? /^([\p{L}_$][\p{L}\p{N}_$.]*)\(\s*(?:[\p{L}_$][\p{L}\p{N}_$]*:\s*)?$/u.exec(cur.slice(0, cut))?.[1] : undefined;
    if (wrap && /^[)\s,]*$/.test(cur.slice(cut + old.length))) return [{ text: `${name} is now wrapped in ${q(wrap)}.`, weight: 48 }];
    // Something added with an operator: `a + groups`.
    const more = d.was.length === 0 && d.now.length > 1 && /^(?:\+|-|\*|\/|%|\|\||&&|\?\?)$/.test(d.now[0]!) ? textOf(b.code, d.at + 1, d.now.length - 1) : '';
    if (more && isAtom(more) && !LITERAL.test(more)) return [{ text: `${name} now also uses ${q(more)}.`, weight: 45 }];
    return [{ text: short(target[2]!) && !b.goes ? `${name} is now ${q(target[2]!)}.` : `How ${name} is worked out changed.`, weight: 45 }];
  }
  const where = q(b.code, 50);
  // A line named by a bare bracket or an operator says nothing about where it is.
  const part = target || /^“(?:[{[(]…[}\])]|[?:&|+\-*/=<>,.])/.test(where) ? undefined : partChange(a, b, where, true);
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
    if (twins.length === 1 && twins[0]!.inner === line.inner && twins[0]!.label === line.label && depthOf(twins[0]!) === depthOf(line)) return twins[0];
  }
  return undefined;
}

const OPENS_FUNCTION = /=>\s*[{(]?$|\bfunc(?:tion)?\b.*\{$|^(?:async\s+)?def\b|\|[^|]*\|\s*\{$|^(?!.*\b(?:if|for|while|switch|catch|else|match|with)\b).*\)\s*(?:async\s*)?\{$/;

const FN = String.raw`(?:async\s+)?(?:function\b[^(]*\(|\([^()]*\)\s*(?::[^=]*?)?\s*(?:=>|\{)|[\p{L}_$][\p{L}\p{N}_$]*\s*=>|\|[^|]*\|)`;
/** `const go = () => {`, `x.onclick = function`, `go: () => {`. */
const FN_ASSIGNED = new RegExp(String.raw`^(?:(?:export|const|let|var|final|static|readonly|private|public|protected|auto|val|mut)\s+)*([\p{L}_$][\p{L}\p{N}_$.]*)\s*(?::[^=]*?)?\s*(?::=|=|:)\s*${FN}`, 'u');
const FN_DECLARED = /^(?:(?:export|default|async|pub|static|public|private|protected|override|final)\s+)*(?:function|def|fn|func)\s*\*?\s*(?:self\.)?([\p{L}_$][\p{L}\p{N}_$]*)/u;

/** What the function opened on this line is called: `const go = () => {`, `def inner(`, or the call it is passed to. */
function labelOf(code: string): string | undefined {
  const own = FN_ASSIGNED.exec(code)?.[1] ?? FN_DECLARED.exec(code)?.[1];
  if (own && !NOT_OPERANDS.has(own)) return `“${own}”`;
  // The innermost call still open on this line takes the function as an argument.
  const open: number[] = [];
  const all = [...code.matchAll(TOKEN)];
  for (const [k, m] of all.entries()) {
    if (m[0] in CLOSES) open.push(k);
    else if (/^[)\]}]$/.test(m[0])) open.pop();
  }
  // The function's own `{` stays open too; the call is the last `(`.
  const at = open.filter((k) => all[k]![0] === '(').at(-1);
  if (at !== undefined) return isWord(all[at - 1]?.[0]) && !NOT_CALLS.has(all[at - 1]![0]) ? `the code passed to “${all[at - 1]![0]}”` : undefined;
  const method = /^(?:(?:async|static|public|private|protected|override|get|set|final|abstract)\s+)*(?:[\w<>[\].,*&?:~]+\s+)*([\p{L}_$][\p{L}\p{N}_$]*)\s*\(/u.exec(code)?.[1];
  return method && !NOT_CALLS.has(method) && !NOT_OPERANDS.has(method) ? `“${method}”` : undefined;
}

/** Finds the lines that belong to a function inside the symbol, by indentation. */
function markInner(lines: Line[]): void {
  const first = lines.find((l) => l.code);
  if (!first) return;
  const base = depthOf(first);
  let open: { depth: number; inner: boolean; label?: string }[] = [];
  for (const l of lines) {
    if (!l.code) continue;
    const depth = depthOf(l);
    open = open.filter((x) => x.depth < depth);
    const inside = open.filter((x) => x.inner);
    if (inside.length) {
      l.inner = true;
      l.label = inside.at(-1)!.label;
    }
    const inner = depth > base && OPENS_FUNCTION.test(l.code);
    open.push({ depth, inner, label: inner ? labelOf(l.code) : undefined });
  }
}

/** The statement an `if` guards, so a check can be compared with the one that replaced it. */
function markGuards(lines: Line[]): void {
  const code = lines.filter((l) => l.code);
  code.forEach((l, i) => {
    const b = branch(l.code);
    const next = code[i + 1];
    l.goes = !!next && depthOf(next) > depthOf(l) && !/[{:]$/.test(l.code);
    if (b?.word !== 'if') return;
    l.guard = (b.rest || (next && depthOf(next) > depthOf(l) ? next.code : '')).replace(/\s+else\b.*$/, '').replace(/[;}\s]+$/, '');
  });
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
  markGuards(a);
  markGuards(b);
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
  const around: Around = { before: new Set(ta), after: new Set(tb), added: hunks.flatMap((h) => h.ins.map((l) => l.code)), removed: hunks.flatMap((h) => h.del.map((l) => l.code)) };
  hunks.forEach((h, hunk) => {
    const del = settle(h.del, movedOut).filter((l) => !home?.code.has(l.code));
    let ins = settle(h.ins, movedIn);
    const rest: Line[] = [];
    const facts: Fact[] = [];
    for (const d of del) {
      if (kept(d)) continue;
      let twin = ins.find((x) => similar(d, x)) ?? only(del, ins, d);
      // `if (a) x()` that became `if (!a) y()` is two branches, not one check turned around.
      // Same check, but it now leaves with another value: also two things to tell.
      const [bd, bt] = [branch(d.code), branch(twin?.code ?? '')];
      if (twin && d.guard !== twin.guard && bd?.word === 'if' && bt?.word === 'if' && (bd.cond !== bt.cond || (leaving(d.guard ?? '') && leaving(twin.guard ?? '')))) twin = undefined;
      if (!twin) {
        rest.push(d);
        continue;
      }
      ins = ins.filter((x) => x !== twin);
      facts.push(...rewritten(d, twin, around));
    }
    facts.push(...oneSided(rest, false, file, still, textB), ...oneSided(ins.filter((l) => !(stored && /^return\s+[\w$]+;?$/.test(l.code))), true, file, new Set(), textA));
    found.push(...facts.map((f) => ({ ...f, hunk })));
  });
  if (found.length === 0 && moved.size && hunks.every((h) => [...h.del, ...h.ins].every((l) => moved.has(l.code)))) found.push({ text: 'The same lines run in a different order.', weight: 70, hunk: 0 });
  // Moving code to a new function changes nothing by itself.
  const behaviour = found.some((f) => f.weight >= 70);
  // Many lines came or went and the size changed a lot: that says more than any one detail.
  const [na, nb] = [ca.length, cb.length];
  const changed = hunks.reduce((n, h) => n + h.del.length + h.ins.length, 0);
  if (!home && changed >= 20 && Math.max(na, nb) >= 1.5 * Math.max(1, Math.min(na, nb))) found.push({ text: nb > na ? `It grew from ${na} to ${nb} lines.` : `It shrank from ${na} to ${nb} lines.`, weight: 100, hunk: 0 });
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
  const out: string[] = [];
  // The same parameter under another name: same place, same type and default. Without types, only when nothing else differs.
  const shape = (p: Param): string => p.text.replace(new RegExp(`(?<![\\w$])${p.name.replace(/\$/g, '\\$')}(?![\\w$])`), '§');
  const renamed = new Map<string, string>();
  a.params.forEach((p, i) => {
    const n = b.params[i];
    if (!n || n.name === p.name || b.params.some((x) => x.name === p.name) || a.params.some((x) => x.name === n.name) || shape(p) !== shape(n)) return;
    const typed = shape(p).replace(/§/g, '').trim() !== '';
    if (typed || (a.params.length === b.params.length && a.params.every((x, k) => k === i || x.text === b.params[k]!.text))) renamed.set(p.name, n.name);
  });
  // Where callers pass names, even `_x` to `x` matters.
  const byName = /\.(?:py|rb|dart|gd)$/i.test(file);
  for (const [was, now] of renamed) if (byName || was.replace(/^_+/, '') !== now.replace(/^_+/, '')) out.push(`Its parameter ${q(was)} is now called ${q(now)}.`);
  const added = b.params.filter((p) => !a.params.some((x) => x.name === p.name) && ![...renamed.values()].includes(p.name));
  const gone = a.params.filter((p) => !b.params.some((x) => x.name === p.name) && !renamed.has(p.name));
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
