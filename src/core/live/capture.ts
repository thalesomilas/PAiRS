/**
 * What a burst of saves changed in the code graph, as a self-contained
 * {@link Scene}. Symbol ids change on every re-parse and the store keeps no
 * history, so a baseline is snapshotted (keyed by names) before the first
 * re-index of a burst and compared once the burst is quiet.
 *
 * Pure core: CodeStore plus an injected source reader.
 */

import * as crypto from 'node:crypto';
import * as zlib from 'node:zlib';
import type { CodeStore } from '../../store/graph/codeStore';
import { isTestPath, type EdgeKind, type SymbolKind } from '../indexer/types';
import { moduleKeyOf } from '../analyze/moduleMap';
import { typePatterns } from '../analyze/classDiagram';
import { describeEdit, describeSignature, MAX_FACTS, newCode, openingLines, type Edit, type NewCode } from './edits';

export type ReadSource = (file: string) => string | null;
export type ChangeState = 'added' | 'removed' | 'changed' | 'renamed' | 'context';

export interface SceneNode {
  /** `kind file qualified`: stable across re-parses. */
  key: string;
  name: string;
  qualified: string;
  kind: SymbolKind;
  file: string;
  line: number;
  state: ChangeState;
  previousName?: string;
  signature?: { before: string; after: string };
  /** First sentence of the author's doc comment. */
  doc?: string;
  /** What happened to its code. Quotes source, so it is never recorded. */
  edit?: Edit;
  /** Visible outside its file, where the language says so. */
  exported?: boolean;
  /** Likely design patterns a type gained or lost against the baseline (a hint, not a verdict). */
  patterns?: { gained: string[]; lost: string[] };
}

export interface SceneLink {
  from: string;
  to: string;
  kind: EdgeKind;
  /** `context`: unchanged, drawn to show who is affected. */
  state: 'added' | 'removed' | 'context';
  uncertain: boolean;
}

export interface Affected {
  key: string;
  callers: number;
  /** A few of the unchanged callers. */
  who?: SceneNode[];
}

/** A dependency between two modules that did not exist at the baseline. */
export interface ModuleChange {
  from: string;
  to: string;
  cycle: boolean;
  /** Indices into `scene.links` that make up the dependency. */
  links: number[];
}

/** What the net view is compared with. */
export type Since = 'reviewed' | 'session';

export interface Scene {
  v: 1;
  id: string;
  at: number;
  files: { path: string; status: 'added' | 'changed' | 'removed' }[];
  nodes: SceneNode[];
  links: SceneLink[];
  /** Changed, renamed or removed symbols that other code calls. */
  affected: Affected[];
  /** Only on net scenes. */
  modules?: ModuleChange[];
  /** Set when the scene comes from another git worktree. */
  source?: string;
  /** Files that stopped parsing: reported once they parse again. */
  writing: string[];
  /** Changed symbols left out of an oversized scene. */
  omitted: number;
}

interface Sym extends Omit<SceneNode, 'state' | 'previousName' | 'signature' | 'edit'> {
  endLine: number;
  signature: string;
  hash?: string;
}

interface End {
  key: string;
  name: string;
  qualified: string;
  kind: SymbolKind;
  file: string;
  line: number;
}

interface Link {
  kind: EdgeKind;
  from: End;
  to: End;
  uncertain: boolean;
}

interface FileSnapshot {
  exists: boolean;
  broken: boolean;
  symbols: Map<string, Sym>;
  /** The source that goes with `symbols`, deflated. */
  text?: Buffer;
}

const RELATION_KINDS: readonly EdgeKind[] = ['EXTENDS', 'IMPLEMENTS', 'CALLS', 'READS', 'WRITES', 'REFERENCES', 'DEPENDS_ON', 'IMPORTS'];
const KIND_LIST = RELATION_KINDS.map((k) => `'${k}'`).join(', ');
/** Limits of one burst's scene; the net view is ranked first, so it gets far more room. */
const BURST_LIMITS = { nodes: 150, links: 300 };
const NET_LIMITS = { nodes: 3000, links: 6000 };
const MAX_CALLERS_NAMED = 6;
/** Deflated source kept per tracker to describe edits; files beyond it are tracked by hash alone. */
const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_FILE = 1024 * 1024;
/** New functions searched for code that was moved into them. */
const MAX_FRESH = 200;

/** Files as they were before they first changed after some point in time. */
interface Mark {
  files: Map<string, FileSnapshot>;
  links: Map<string, Link>;
  /** Pattern names of types at the baseline; a type missing here was not judged. */
  patterns: Map<string, string[]>;
}

const newMark = (): Mark => ({ files: new Map(), links: new Map(), patterns: new Map() });
const copyMark = (m: Mark): Mark => ({ files: new Map(m.files), links: new Map(m.links), patterns: new Map(m.patterns) });
/** Types judged per burst and per net view, so a huge refactor stays cheap. */
const PATTERN_CAP = 10;
const PATTERN_KINDS = new Set<string>(['class', 'interface', 'struct', 'trait']);

function remember(mark: Mark, file: string, snap: FileSnapshot, links: readonly Link[]): void {
  if (mark.files.has(file)) return;
  // Links to files already in the mark were captured with those files.
  for (const l of links) {
    const other = l.from.file === file ? l.to.file : l.from.file;
    if (other === file || !mark.files.has(other)) mark.links.set(linkKey(l), l);
  }
  mark.files.set(file, snap);
}

interface Comparison {
  files: Scene['files'];
  writing: string[];
  before: Map<string, Sym>;
  after: Map<string, Sym>;
  beforeLinks: Map<string, Link>;
  afterLinks: Map<string, Link>;
  /** A symbol's own lines, or undefined when the source is not at hand. */
  linesBefore: OwnLines;
  linesAfter: OwnLines;
  /** Whether a compared file still holds a name; undefined when its source is not at hand. */
  mentions: (file: string, name: string) => boolean | undefined;
}

type OwnLines = (s: Sym) => string[] | undefined;

const symKey = (kind: string, file: string, qualified: string): string => `${kind} ${file} ${qualified}`;
const linkKey = (l: Link): string => `${l.kind} ${l.from.key} ${l.to.key}`;
const baseName = (file: string): string => file.slice(file.lastIndexOf('/') + 1);

export function firstSentence(doc: string | null): string | undefined {
  if (!doc) return undefined;
  const text = doc.replace(/^[\s/*#]+/gm, '').split(/\n\s*\n/)[0]!.replace(/\s+/g, ' ').trim();
  const end = /[.!?](\s|$)/.exec(text);
  const s = end ? text.slice(0, end.index + 1) : text;
  if (!s || s.startsWith('@')) return undefined;
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
}

const isUnder = (q: string, owner: string): boolean => q.startsWith(`${owner}.`) || q.startsWith(`${owner}::`);

/**
 * One-line symbols that stand on a line with others and have no lines of their
 * own: members of a type written on one line, or `{ a() {}, b() {} }`. Only
 * their signature can tell whether they changed; the owner (or enclosing
 * symbol) keeps the line, and with it the account of the edit. Without anyone
 * to take the line they stay as they were.
 */
function sharedLines(spans: readonly Sym[]): Set<Sym> {
  const groups = new Map<string, Sym[]>();
  for (const s of spans) if (s.line === s.endLine) groups.set(`${s.line}`, [...(groups.get(`${s.line}`) ?? []), s]);
  const out = new Set<Sym>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const s of group) {
      const owned = group.some((o) => o !== s && isUnder(s.qualified, o.qualified));
      const everyone = group.every((o) => o === s || isUnder(o.qualified, s.qualified));
      const enclosed = spans.some((o) => o.line <= s.line && o.endLine >= s.endLine && o.endLine > o.line);
      if (!everyone && (owned || enclosed)) out.add(s);
    }
  }
  return out;
}

/** A symbol's lines without those of its children: a changed method is not also a changed class. */
function ownLines(lines: readonly string[], sym: Sym, spans: readonly Sym[], shared: ReadonlySet<Sym>): string[] {
  if (shared.has(sym)) return [];
  const children = spans.filter((c) => c !== sym && !shared.has(c) && c.line >= sym.line && c.endLine <= sym.endLine && c.endLine - c.line < sym.endLine - sym.line);
  const own: string[] = [];
  for (let n = sym.line; n <= sym.endLine && n <= lines.length; n++) {
    if (!children.some((c) => n >= c.line && n <= c.endLine)) own.push(lines[n - 1]!);
  }
  return own;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Hash of a symbol's own lines: its name is masked (so a rename keeps the hash), and indentation and blank lines do not count. */
function bodyHash(lines: readonly string[], name: string): string {
  const own = lines.map((l) => l.trim()).filter(Boolean);
  const text = own.join('\n').replace(new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`, 'g'), '\u0001');
  return crypto.createHash('sha1').update(text).digest('hex');
}

/** Looks up own lines in kept sources. Lines that do not match the symbol's hash belong to another version and are refused. */
function linesFrom(files: ReadonlyMap<string, FileSnapshot>): OwnLines {
  const split = new Map<string, { lines: string[]; spans: Sym[]; shared: Set<Sym> }>();
  return (s) => {
    const snap = files.get(s.file);
    if (!snap?.text || !s.hash) return undefined;
    let f = split.get(s.file);
    if (!f) {
      const spans = [...snap.symbols.values()];
      split.set(s.file, (f = { lines: zlib.inflateRawSync(snap.text).toString('utf8').split('\n'), spans, shared: sharedLines(spans) }));
    }
    const sym = snap.symbols.get(s.key)!;
    if (f.shared.has(sym)) return undefined;
    const own = ownLines(f.lines, sym, f.spans, f.shared);
    return bodyHash(own, s.name) === s.hash ? own : undefined;
  };
}

export class ChangeTracker {
  /** Last seen body hashes per file; the disk no longer has the old text once we hear of a change. */
  private bodies = new Map<string, Map<string, string>>();
  /** The source each entry of `bodies` was made from, deflated. */
  private texts = new Map<string, Buffer>();
  private textBytes = 0;
  /** The current burst. */
  private burst = newMark();
  /** Long-lived baselines for the net view. */
  private marks: Record<Since, Mark> = { reviewed: newMark(), session: newMark() };
  private sessionEnded = false;
  private chain: Promise<unknown> = Promise.resolve();
  private seq = 0;
  private patternBudget = PATTERN_CAP;

  constructor(
    private readonly store: CodeStore,
    private readonly read: ReadSource,
    private readonly now: () => number = Date.now
  ) {}

  private serial<T>(op: () => Promise<T>): Promise<T> {
    const next = this.chain.then(op, op);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Remember the bodies of everything indexed, so later edits inside a body are noticed. */
  async seed(): Promise<void> {
    let n = 0;
    for (const f of await this.store.listFiles()) {
      // One queue entry per file, so a save during seeding is not held up.
      await this.serial(async () => {
        if (this.burst.files.has(f.path) || this.bodies.has(f.path)) return;
        this.bodies.set(f.path, this.hashes(f.path, await this.snapshot(f.path)));
      });
      if (++n % 50 === 0) await new Promise((r) => setImmediate(r));
    }
  }

  /** Call before re-indexing `files`. Repeated calls extend the same burst. */
  begin(files: readonly string[]): Promise<void> {
    return this.serial(async () => {
      for (const file of files) {
        if (this.burst.files.has(file)) continue;
        const snap = await this.snapshot(file);
        snap.text = this.texts.get(file);
        const known = this.bodies.get(file);
        for (const [k, s] of snap.symbols) s.hash = known?.get(k);
        const links = await this.links(file);
        const marks = [this.burst, this.marks.reviewed, this.marks.session];
        // Judged before the change lands; only for types, and only a few per burst.
        const pats = new Map<string, string[]>();
        if (marks.some((m) => !m.files.has(file))) {
          for (const sym of snap.symbols.values()) {
            if (!PATTERN_KINDS.has(sym.kind) || this.patternBudget <= 0) continue;
            this.patternBudget--;
            const names = await this.patternsOf(sym.file, sym.kind, sym.qualified);
            if (names) pats.set(sym.key, names);
          }
        }
        for (const mark of marks) {
          if (!mark.files.has(file)) for (const [k, v] of pats) mark.patterns.set(k, v);
          remember(mark, file, snap, links);
        }
      }
    });
  }

  /** The burst is quiet: what changed since {@link begin}, or null if nothing structural did. */
  end(): Promise<Scene | null> {
    return this.serial(async () => {
      const base = this.burst;
      this.burst = newMark();
      this.patternBudget = PATTERN_CAP;
      const diff = await this.compare(base, (file, now) => this.bodies.set(file, this.hashes(file, now)).get(file)!);
      // A half-written file keeps its old baseline for the next burst.
      for (const file of diff.writing) {
        this.burst.files.set(file, base.files.get(file)!);
        for (const [k, l] of base.links) if (l.from.file === file || l.to.file === file) this.burst.links.set(k, l);
      }
      const scene = buildScene(diff, BURST_LIMITS);
      if (scene.nodes.length === 0 && scene.links.length === 0 && diff.writing.length === 0) return null;
      await this.annotateContext(scene);
      const at = this.now();
      return { v: 1, id: `${at}-${++this.seq}`, at, files: diff.files, writing: diff.writing, ...scene };
    });
  }

  /**
   * The difference between a baseline and the code as it is now: whatever was
   * added and taken away again in between does not show. Null if nothing differs.
   */
  net(since: Since): Promise<Scene | null> {
    return this.serial(async () => {
      const diff = await this.compare(this.marks[since], (file) => this.bodies.get(file) ?? new Map());
      const scene = buildScene(diff, NET_LIMITS);
      if (scene.nodes.length === 0 && scene.links.length === 0 && diff.writing.length === 0) return null;
      await this.annotatePatterns(scene.nodes, this.marks[since]);
      await this.annotateContext(scene);
      const modules = await this.newModuleDependencies(scene.links, scene.nodes);
      return { v: 1, id: `net-${since}`, at: this.now(), files: diff.files, writing: diff.writing, modules, ...scene };
    });
  }

  /** Unchanged symbols come from edges, which do not carry what a symbol says about itself. */
  private async annotateContext(scene: Pick<Scene, 'nodes' | 'affected'>): Promise<void> {
    const byFile = new Map<string, SceneNode[]>();
    for (const n of [...scene.nodes, ...scene.affected.flatMap((a) => a.who ?? [])]) {
      if (n.state === 'context' && n.kind !== 'module') byFile.set(n.file, [...(byFile.get(n.file) ?? []), n]);
    }
    for (const [file, nodes] of byFile) {
      const { symbols } = await this.snapshot(file);
      for (const n of nodes) {
        const s = symbols.get(n.key);
        if (s?.doc) n.doc = s.doc;
      }
    }
  }

  /** Likely pattern names of one stored type, or null if it is not there. */
  private async patternsOf(file: string, kind: string, qualified: string): Promise<string[] | null> {
    const row = (await this.store.query(`SELECT id FROM Symbol WHERE file = ? AND kind = ? AND qualified = ? LIMIT 1`, { a: file, b: kind, c: qualified }))[0];
    const sym = row ? await this.store.get(Number(row.id)) : null;
    if (!sym) return null;
    return (await typePatterns(this.store, sym, this.read)).map((h) => h.pattern);
  }

  /**
   * Sets `patterns` on the (few) types whose pattern set differs from the
   * baseline. A type is judged when it is in the scene or when one of its
   * members changed (a class's own body hash leaves its members out); the
   * latter are added to the scene as changed.
   */
  private async annotatePatterns(nodes: SceneNode[], base: Mark): Promise<void> {
    const byKey = new Map(nodes.map((n) => [n.key, n]));
    const todo: SceneNode[] = [];
    const queued = new Set<string>();
    const queue = (n: SceneNode): void => {
      if (queued.has(n.key)) return;
      queued.add(n.key);
      todo.push(n);
    };
    for (const n of nodes) if (PATTERN_KINDS.has(n.kind) && n.state !== 'removed' && n.state !== 'renamed') queue(n);
    for (const n of [...nodes]) {
      if (n.state === 'context' || PATTERN_KINDS.has(n.kind)) continue;
      const parent = n.qualified.replace(/(\.|::)[^.:]+$/, '');
      if (parent === n.qualified) continue;
      for (const kind of PATTERN_KINDS) {
        const key = symKey(kind, n.file, parent);
        if (byKey.has(key)) queue(byKey.get(key)!);
        else if (base.patterns.has(key)) queue({ key, name: parent.split(/\.|::/).pop()!, qualified: parent, kind: kind as SymbolKind, file: n.file, line: 0, state: 'changed' });
      }
    }
    let left = PATTERN_CAP;
    for (const n of todo) {
      if (left <= 0) break;
      const before = n.state === 'added' ? [] : base.patterns.get(n.key);
      if (!before) continue;
      left--;
      const now = await this.patternsOf(n.file, n.kind, n.qualified);
      if (!now) continue;
      const gained = now.filter((p) => !before.includes(p));
      const lost = before.filter((p) => !now.includes(p));
      if (!gained.length && !lost.length) continue;
      n.patterns = { gained, lost };
      if (n.state === 'context') n.state = 'changed';
      if (!byKey.has(n.key)) {
        if (n.line === 0) n.line = Number((await this.store.query(`SELECT startLine FROM Symbol WHERE file = ? AND kind = ? AND qualified = ? LIMIT 1`, { a: n.file, b: n.kind, c: n.qualified }))[0]?.startLine ?? 1);
        nodes.push(n);
      }
    }
  }

  /** An agent session closed: marking it reviewed also starts the session baseline again. */
  endSession(): void {
    this.sessionEnded = true;
  }

  /** The developer has seen it all: the "since I last looked" baseline starts again. */
  markReviewed(): Promise<void> {
    return this.serial(async () => {
      // An agent session that was closed is reviewed with it: the next one starts from here.
      if (this.sessionEnded) {
        this.marks.session = copyMark(this.burst);
        this.sessionEnded = false;
      }
      // Changes of a burst that is still open have not been shown yet.
      this.marks.reviewed = copyMark(this.burst);
    });
  }

  /** `hashesOf` gives the body hashes that go with a file's current symbols. */
  private async compare(base: Mark, hashesOf: (file: string, now: FileSnapshot) => Map<string, string>): Promise<Comparison> {
    const current = new Map<string, FileSnapshot>();
    const out: Comparison = {
      files: [],
      writing: [],
      before: new Map(),
      after: new Map(),
      beforeLinks: new Map(),
      afterLinks: new Map(),
      linesBefore: linesFrom(base.files),
      linesAfter: linesFrom(current),
      mentions: (file, name) => {
        const text = current.get(file)?.text;
        return text && new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(zlib.inflateRawSync(text).toString('utf8'));
      },
    };
    const settled = new Set<string>();
    for (const [file, was] of base.files) {
      const now = await this.snapshot(file);
      if (now.broken && !was.broken) {
        out.writing.push(file);
        continue;
      }
      settled.add(file);
      const hashes = hashesOf(file, now);
      now.text = this.texts.get(file);
      current.set(file, now);
      for (const [k, s] of now.symbols) out.after.set(k, { ...s, hash: hashes.get(k) });
      for (const [k, s] of was.symbols) out.before.set(k, s);
      for (const l of await this.links(file)) out.afterLinks.set(linkKey(l), l);
      if (was.exists || now.exists) out.files.push({ path: file, status: !was.exists ? 'added' : !now.exists ? 'removed' : 'changed' });
    }
    // Links of a half-written file wait with it.
    const held = new Set(out.writing);
    const comparable = (links: Map<string, Link>): Map<string, Link> =>
      new Map([...links].filter(([, l]) => (settled.has(l.from.file) || settled.has(l.to.file)) && !held.has(l.from.file) && !held.has(l.to.file)));
    out.beforeLinks = comparable(base.links);
    out.afterLinks = comparable(out.afterLinks);
    return out;
  }

  /** Module pairs whose every resolved connection is new, and whether they close a loop. Tests do not count. */
  private async newModuleDependencies(links: readonly SceneLink[], nodes: readonly SceneNode[]): Promise<ModuleChange[]> {
    const fileOf = new Map(nodes.map((n) => [n.key, n.file]));
    const pairOf = (a: string, b: string): string | null => {
      const from = moduleKeyOf(a);
      const to = moduleKeyOf(b);
      return from === to || isTestPath(a) || isTestPath(b) ? null : `${from}\n${to}`;
    };
    const added = new Map<string, { ends: Set<string>; links: number[] }>();
    const existed = new Set<string>();
    links.forEach((l, i) => {
      if (l.uncertain || l.state === 'context') return;
      const pair = pairOf(fileOf.get(l.from)!, fileOf.get(l.to)!);
      if (pair === null) return;
      if (l.state === 'removed') {
        existed.add(pair);
        return;
      }
      const entry = added.get(pair) ?? { ends: new Set<string>(), links: [] };
      entry.ends.add(`${l.from}\n${l.to}`);
      entry.links.push(i);
      added.set(pair, entry);
    });
    if (added.size === 0) return [];
    const rows = await this.store.query(
      `SELECT a.file AS f, b.file AS t, COUNT(DISTINCT a.kind || ' ' || a.qualified || ' ' || b.kind || ' ' || b.qualified) AS n
       FROM Edge e JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind IN (${KIND_LIST}) AND e.confidence = 'resolved' AND a.file <> b.file
       GROUP BY a.file, b.file`
    );
    const total = new Map<string, number>();
    const graph = new Map<string, Set<string>>();
    for (const r of rows) {
      const pair = pairOf(String(r.f), String(r.t));
      if (pair === null) continue;
      total.set(pair, (total.get(pair) ?? 0) + Number(r.n));
      const [from, to] = pair.split('\n') as [string, string];
      graph.set(from, (graph.get(from) ?? new Set()).add(to));
    }
    const reaches = (start: string, goal: string): boolean => {
      const seen = new Set([start]);
      const todo = [start];
      while (todo.length) {
        for (const next of graph.get(todo.pop()!) ?? []) {
          if (next === goal) return true;
          if (!seen.has(next)) {
            seen.add(next);
            todo.push(next);
          }
        }
      }
      return false;
    };
    const out: ModuleChange[] = [];
    for (const [pair, entry] of added) {
      const n = total.get(pair) ?? 0;
      if (existed.has(pair) || n === 0 || n > entry.ends.size) continue;
      const [from, to] = pair.split('\n') as [string, string];
      out.push({ from, to, cycle: reaches(to, from), links: entry.links });
    }
    return out;
  }

  private async snapshot(file: string): Promise<FileSnapshot> {
    const record = (await this.store.query(`SELECT parseError FROM File WHERE path = ?`, { file }))[0];
    const symbols = new Map<string, Sym>();
    const rows = await this.store.query(
      `SELECT name, qualified, kind, startLine, endLine, signature, doc, exported FROM Symbol WHERE file = ? AND kind <> 'module' ORDER BY startLine`,
      { file }
    );
    for (const r of rows) {
      const kind = r.kind as SymbolKind;
      const qualified = String(r.qualified);
      // Overloads share a name: number them so adding or dropping one shows.
      let key = symKey(kind, file, qualified);
      for (let i = 2; symbols.has(key); i++) key = `${symKey(kind, file, qualified)} ${i}`;
      const doc = firstSentence(r.doc == null ? null : String(r.doc));
      const signature = r.signature == null ? '' : String(r.signature);
      symbols.set(key, {
        key,
        name: String(r.name),
        qualified,
        kind,
        file,
        line: Number(r.startLine),
        endLine: Number(r.endLine),
        signature,
        ...(doc ? { doc } : {}),
        ...(Number(r.exported) === 1 ? { exported: true } : {}),
      });
    }
    return { exists: record !== undefined, broken: Number(record?.parseError ?? 0) === 1, symbols };
  }

  private hashes(file: string, snap: FileSnapshot): Map<string, string> {
    const out = new Map<string, string>();
    const source = snap.exists ? this.read(file) : null;
    this.keepText(file, source);
    if (source === null) return out;
    const lines = source.split('\n');
    const spans = [...snap.symbols.values()];
    const shared = sharedLines(spans);
    for (const sym of spans) out.set(sym.key, shared.has(sym) ? bodyHash([sym.signature || sym.kind], sym.name) : bodyHash(ownLines(lines, sym, spans, shared), sym.name));
    return out;
  }

  private keepText(file: string, source: string | null): void {
    this.textBytes -= this.texts.get(file)?.length ?? 0;
    this.texts.delete(file);
    if (source === null || source.length > MAX_TEXT_FILE || this.textBytes >= MAX_TEXT_BYTES) return;
    const text = zlib.deflateRawSync(source, { level: 1 });
    this.texts.set(file, text);
    this.textBytes += text.length;
  }

  private async links(file: string): Promise<Link[]> {
    const rows = await this.store.query(
      `SELECT e.kind AS kind, e.confidence AS conf,
              a.name AS an, a.qualified AS aq, a.kind AS ak, a.file AS af, a.startLine AS al,
              b.name AS bn, b.qualified AS bq, b.kind AS bk, b.file AS bf, b.startLine AS bl
       FROM Edge e JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind IN (${KIND_LIST}) AND (a.file = ? OR b.file = ?)`,
      { a: file, b: file }
    );
    const end = (r: Record<string, unknown>, p: 'a' | 'b'): End => {
      const kind = r[`${p}k`] as SymbolKind;
      const f = String(r[`${p}f`]);
      const qualified = kind === 'module' ? baseName(f) : String(r[`${p}q`]);
      return { key: symKey(kind, f, qualified), name: kind === 'module' ? baseName(f) : String(r[`${p}n`]), qualified, kind, file: f, line: Number(r[`${p}l`]) };
    };
    const out = new Map<string, Link>();
    for (const r of rows) {
      const l: Link = { kind: r.kind as EdgeKind, from: end(r, 'a'), to: end(r, 'b'), uncertain: r.conf !== 'resolved' };
      const prev = out.get(linkKey(l));
      if (!prev || (prev.uncertain && !l.uncertain)) out.set(linkKey(l), l);
    }
    return [...out.values()];
  }
}

function node(s: Sym, state: ChangeState, extra: Partial<SceneNode> = {}): SceneNode {
  const { key, name, qualified, kind, file, line, doc, exported } = s;
  return { key, name, qualified, kind, file, line, state, ...(doc ? { doc } : {}), ...(exported ? { exported } : {}), ...extra };
}

const contextNode = ({ key, name, qualified, kind, file, line }: End): SceneNode => ({ key, name, qualified, kind, file, line, state: 'context' });

/** What differs between the two sides of a comparison. */
function buildScene(
  { files, before, after, beforeLinks, afterLinks, linesBefore, linesAfter, mentions }: Comparison,
  limits: { nodes: number; links: number }
): Pick<Scene, 'nodes' | 'links' | 'affected' | 'omitted'> {
  const added = [...after.values()].filter((s) => !before.has(s.key));
  const removed = [...before.values()].filter((s) => !after.has(s.key));
  const changed = new Map<string, SceneNode>();

  // A rename is a removal and an addition with the same body; only unambiguous pairs count.
  const renames = new Map<string, string>();
  const sig = (s: Sym): string => `${s.kind} ${s.file} ${s.hash}`;
  for (const gone of removed) {
    if (!gone.hash) continue;
    const to = added.filter((s) => s.hash && sig(s) === sig(gone));
    if (to.length !== 1 || removed.filter((s) => s.hash && sig(s) === sig(gone)).length !== 1) continue;
    renames.set(gone.key, to[0]!.key);
    changed.set(to[0]!.key, node(to[0]!, 'renamed', { previousName: gone.name }));
  }
  for (const s of added) if (!changed.has(s.key)) changed.set(s.key, node(s, 'added'));
  for (const s of removed) if (!renames.has(s.key)) changed.set(s.key, node(s, 'removed'));
  for (const s of after.values()) {
    const was = before.get(s.key);
    if (!was) continue;
    const resigned = was.signature !== s.signature;
    if (resigned || (was.hash && s.hash && was.hash !== s.hash)) {
      changed.set(s.key, node(s, 'changed', resigned ? { signature: { before: was.signature, after: s.signature } } : {}));
    }
  }
  // Code that left a function for a new one is moved, not gone.
  const fresh: NewCode[] = [];
  for (const s of added) {
    const lines = fresh.length < MAX_FRESH && changed.get(s.key)?.state === 'added' && (s.kind === 'function' || s.kind === 'method') && linesAfter(s);
    if (lines) fresh.push(newCode(s.name, lines, s.file));
  }
  for (const n of [...changed.values()].slice(0, limits.nodes)) {
    const now = after.get(n.key);
    if (!now || n.state === 'renamed') continue;
    const lines = linesAfter(now);
    if (!lines) continue;
    if (n.state === 'added') {
      n.edit = { facts: [], code: openingLines(lines), effect: 'other' };
      continue;
    }
    const was = before.get(n.key)!;
    const old = linesBefore(was);
    if (!old) continue;
    n.edit = describeEdit(old, lines, n.file, fresh);
    // The members of a type are symbols of their own.
    if (n.edit.effect === 'layout' && n.kind !== 'function' && n.kind !== 'method') n.edit.facts = ['Outside its members, only comments or layout changed.'];
    const told = n.signature ? describeSignature(was.signature, now.signature, n.file) : [];
    // The signature says it better than the line it stands on.
    if (n.signature) n.edit = { ...n.edit, facts: [...told, ...n.edit.facts].slice(0, MAX_FACTS), effect: 'behaviour' };
  }

  const gone = new Set(files.filter((f) => f.status === 'removed').map((f) => f.path));
  // Incoming calls to what changed, counted before the old links disappear.
  const callers = new Map<string, Map<string, End>>();
  for (const l of beforeLinks.values()) {
    if (l.kind !== 'CALLS' || l.uncertain || l.from.key === l.to.key || changed.has(l.from.key)) continue;
    // A caller whose file went away took its call with it.
    if (gone.has(l.from.file)) continue;
    // A file's top-level code is no symbol that can be seen to change: look for the name itself.
    if (l.from.kind === 'module' && changed.get(l.to.key)?.state === 'removed' && mentions(l.from.file, l.to.name) === false) continue;
    const key = renames.get(l.to.key) ?? l.to.key;
    const n = changed.get(key);
    if (!n || !(n.state === 'removed' || n.state === 'renamed' || n.signature)) continue;
    // Only a signature change leaves the call in place to be checked; a dropped call is not affected.
    if (n.state === 'changed' && !afterLinks.has(linkKey(l))) continue;
    callers.set(key, (callers.get(key) ?? new Map()).set(l.from.key, l.from));
  }

  // Links under the new names, so a rename does not read as rewiring.
  const renamed = (e: End): End => {
    const to = renames.get(e.key);
    return to ? after.get(to)! : e;
  };
  const was = new Map<string, Link>();
  for (const l of beforeLinks.values()) {
    const m = { ...l, from: renamed(l.from), to: renamed(l.to) };
    was.set(linkKey(m), m);
  }
  const delta: { link: Link; state: 'added' | 'removed' }[] = [];
  for (const [k, l] of afterLinks) if (!was.has(k)) delta.push({ link: l, state: 'added' });
  for (const [k, l] of was) if (!afterLinks.has(k)) delta.push({ link: l, state: 'removed' });
  const calls = new Set(delta.filter((d) => d.link.kind === 'CALLS').map((d) => `${d.state} ${d.link.from.key} ${d.link.to.key}`));
  const kept = delta
    .filter((d) => d.link.from.key !== d.link.to.key)
    .filter((d) => !((d.link.kind === 'REFERENCES' || d.link.kind === 'DEPENDS_ON') && calls.has(`${d.state} ${d.link.from.key} ${d.link.to.key}`)));

  const nodes = new Map([...changed].slice(0, limits.nodes));
  const links: SceneLink[] = [];
  for (const { link, state } of kept.slice(0, limits.links)) {
    for (const e of [link.from, link.to]) {
      if (nodes.has(e.key)) continue;
      nodes.set(e.key, contextNode(e));
    }
    links.push({ from: link.from.key, to: link.to.key, kind: link.kind, state, uncertain: link.uncertain });
  }
  return {
    nodes: [...nodes.values()],
    links,
    affected: [...callers]
      .filter(([k]) => nodes.has(k))
      .map(([key, who]) => ({ key, callers: who.size, who: [...who.values()].slice(0, MAX_CALLERS_NAMED).map(contextNode) })),
    omitted: Math.max(0, changed.size - limits.nodes),
  };
}
