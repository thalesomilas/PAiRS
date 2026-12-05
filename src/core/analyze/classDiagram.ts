/**
 * classDiagram() — a Mermaid `classDiagram` built from the existing index.
 *
 * Types and methods are index symbols; inheritance/realization are EXTENDS and
 * IMPLEMENTS edges. Has-a relations are derived from field types:
 *   composition  `*--`  the owner (or a member) also has a CALLS edge to T
 *   aggregation  `o--`  collection-typed field the owner does not construct
 *   association  `-->`  anything else
 * Some fields are not indexed (TS constructor parameter properties, TS
 * interface members, Rust struct fields, enum values, Java field types), so
 * those are parsed from signatures or, via the injected `readSource`, from the
 * declaration's own lines.
 *
 * A type name in a field only becomes a relation when it matches exactly one
 * type (same file preferred). Fuzzy edges are excluded unless includeFuzzy.
 *
 * Pure core: no vscode, no fs — walks the CodeStore interface only.
 */

import { escapeRegExp } from './regex';
import type { CodeStore } from '../../store/graph/codeStore';
import { detectPatterns, patternLabel, type PatternHint } from './designPatterns';
import { antiPatterns, antiPatternLabel, type AntiPatternFinding } from './antiPatterns';
import type { CodeLang, EdgeConfidence, EdgeRecord, SymbolKind, SymbolRecord } from '../indexer/types';

export interface ClassDiagramOptions {
  /** Centre the diagram on this type (bare or qualified name). */
  name?: string;
  /** Only types in this directory or file. */
  path?: string;
  /** Hops from `name` (default 1). Ignored without `name`. */
  depth?: number;
  includeFuzzy?: boolean;
  /** Max types in the diagram (default 30). */
  limit?: number;
}

export interface DiagramMember {
  kind: 'field' | 'method' | 'value';
  name: string;
  /** Field type or method return type, as written. */
  type: string | null;
  /** Method parameter names. */
  params?: string[];
  visibility: '+' | '-' | '#';
}

export interface DiagramType {
  /** Unique Mermaid class id. */
  id: string;
  symbol: SymbolRecord;
  stereotype: string | null;
  members: DiagramMember[];
  /** Likely design patterns (structural hints, not proof). */
  patterns?: PatternHint[];
  /** Anti-patterns of the type itself (god class, cycle, ...). */
  antiPatterns?: AntiPatternFinding[];
}

export type RelationKind = 'extends' | 'implements' | 'composition' | 'aggregation' | 'association';

export interface DiagramRelation {
  kind: RelationKind;
  /** Symbol ids: the subtype / field owner. */
  fromId: number;
  /** Symbol ids: the supertype / field type. */
  toId: number;
  /** Field names (has-a relations only). */
  labels: string[];
  many: boolean;
  fuzzy: boolean;
}

export interface ClassDiagramResult {
  types: DiagramType[];
  relations: DiagramRelation[];
  /** Types dropped by `limit`. */
  omitted: number;
}

export type ClassDiagramOutcome =
  | ClassDiagramResult
  | { error: 'not_found'; name: string }
  | { error: 'ambiguous'; name: string; candidates: SymbolRecord[] };

export const CLASS_DIAGRAM_DEFAULT_LIMIT = 30;
const MEMBERS_SHOWN = 20;
const TYPE_KINDS: SymbolKind[] = ['class', 'struct', 'interface', 'enum', 'trait'];

type ReadSource = (relPath: string) => string | null;

// -- Source-text helpers ----------------------------------------------------------------

/** Removes `//` and block comments, leaving string literals intact. */
function stripComments(src: string): string {
  return src.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (_m, str) => str ?? ' ');
}

/** Visits each character outside string literals with its bracket depth (`=>`/`->` are not brackets). */
function scan(text: string, visit: (ch: string, i: number, depth: number) => boolean | void): void {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === '`' || (c === "'" && /^'(?:\\.|[^'\\\n])*'/.test(text.slice(i)))) {
      quote = c;
      continue;
    }
    const arrow = c === '>' && (text[i - 1] === '=' || text[i - 1] === '-');
    if (c === ')' || c === ']' || c === '}' || (c === '>' && !arrow)) depth--;
    if (visit(c, i, depth) === true) return;
    if (c === '(' || c === '[' || c === '{' || c === '<') depth++;
  }
}

function splitTopLevel(text: string, isBreak: (ch: string, i: number) => boolean): string[] {
  const out: string[] = [];
  let start = 0;
  scan(text, (c, i, depth) => {
    if (depth === 0 && isBreak(c, i)) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  });
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Splits `(params)ret` as the extractor stores it; `ret` loses its leading `:` / `->`. */
function splitSignature(sig: string | null): { params: string; ret: string | null } {
  if (!sig || !sig.startsWith('(')) return { params: '', ret: sig?.trim() || null };
  let close = -1;
  scan(sig, (c, i, depth) => {
    if (c === ')' && depth === 0) {
      close = i;
      return true;
    }
  });
  if (close < 0) return { params: '', ret: null };
  const ret = sig.slice(close + 1).trim().replace(/^(?::|->)\s*/, '');
  return { params: sig.slice(1, close), ret: ret || null };
}

function paramList(params: string): string[] {
  return splitTopLevel(stripComments(params), (c) => c === ',');
}

function paramName(p: string, lang: CodeLang): string {
  const bare = p.replace(/@\w+(?:\([^)]*\))?\s*/g, '').replace(/^(?:(?:private|protected|public|readonly|override|final|mut|const)\s+)+/, '');
  if (bare.startsWith('{') || bare.startsWith('[')) return 'options';
  // C-family and Java/Dart write `Type name`; everyone else leads with the name.
  if (lang === 'java' || lang === 'c' || lang === 'cpp' || lang === 'dart') {
    return /([A-Za-z_]\w*)\s*(?:=.*|\[\])?$/s.exec(bare)?.[1] ?? bare;
  }
  return /^[&*.\s]*(?:'\w+\s+)?(?:mut\s+)?([A-Za-z_$][\w$]*\??)/.exec(bare)?.[1] ?? bare;
}

/** `new Foo(` in an initialiser: the field's type when none is written. */
function constructedType(text: string): string | null {
  return /=\s*new\s+([A-Za-z_$][\w$.]*(?:<[^()]*>)?)\s*\(/.exec(text)?.[1] ?? null;
}

/** TS constructor parameter properties — real fields that are not indexed as symbols. */
export function parameterProperties(signature: string | null): DiagramMember[] {
  const out: DiagramMember[] = [];
  for (const raw of paramList(splitSignature(signature).params)) {
    const p = raw.replace(/^(?:@[\w.]+(?:\([^)]*\))?\s*)+/, '');
    const m = /^((?:(?:private|protected|public|readonly|override)\s+)+)([A-Za-z_$][\w$]*)\s*[?!]?\s*([\s\S]*)$/.exec(p);
    if (!m) continue;
    const [, mods, name, rest] = m as unknown as [string, string, string, string];
    let type: string | null = null;
    if (rest.startsWith(':')) {
      const body = rest.slice(1);
      type = splitTopLevel(body, (c, i) => c === '=' && body[i + 1] !== '>')[0] ?? null;
    }
    type ??= constructedType(rest);
    out.push({ kind: 'field', name: name!, type, visibility: visibilityOf(mods!) });
  }
  return out;
}

function visibilityOf(modifiers: string): '+' | '-' | '#' {
  if (/\bprivate\b/.test(modifiers)) return '-';
  if (/\bprotected\b/.test(modifiers)) return '#';
  return '+';
}

/** The declaration's own lines, or null when unreadable. */
function declText(s: SymbolRecord, read: ReadSource): string | null {
  const text = read(s.file);
  return text === null ? null : text.split('\n').slice(s.startLine - 1, s.endLine).join('\n');
}

/** Text between the first top-level `{` of a declaration and its matching `}`. */
function braceBody(decl: string): string | null {
  const text = stripComments(decl);
  let open = -1;
  let close = -1;
  scan(text, (c, i, depth) => {
    if (open < 0 && c === '{' && depth === 0) open = i;
    else if (open >= 0 && c === '}' && depth === 0) {
      close = i;
      return true;
    }
  });
  return open >= 0 && close > open ? text.slice(open + 1, close) : null;
}

/** TS interface / object type alias members. */
function interfaceMembers(body: string): DiagramMember[] {
  const startsMember = /^\s*(?:readonly\s+)?(?:[A-Za-z_$][\w$]*|'[^'\n]*'|"[^"\n]*")\??\s*[:(<]/;
  const out: DiagramMember[] = [];
  for (const part of splitTopLevel(body, (c, i) => c === ';' || c === ',' || (c === '\n' && startsMember.test(body.slice(i + 1))))) {
    const m = /^(?:readonly\s+)?([A-Za-z_$][\w$]*|'[^']*'|"[^"]*")(\?)?\s*([:(<][\s\S]*)$/.exec(part);
    if (!m) continue;
    const name = m[1]!.replace(/^['"]|['"]$/g, '');
    const rest = m[3]!;
    if (rest.startsWith(':')) {
      out.push({ kind: 'field', name, type: rest.slice(1).trim(), visibility: '+' });
    } else {
      const sig = splitSignature(rest.slice(Math.max(0, rest.indexOf('('))));
      out.push({ kind: 'method', name, type: sig.ret, params: paramList(sig.params).map((p) => paramName(p, 'typescript')), visibility: '+' });
    }
  }
  return out;
}

function rustFields(body: string): DiagramMember[] {
  const out: DiagramMember[] = [];
  for (const part of splitTopLevel(body, (c) => c === ',')) {
    const m = /^(?:#\[[^\n]*\]\s*)*(pub(?:\s*\([^)]*\))?\s+)?([A-Za-z_]\w*)\s*:(?!:)\s*([\s\S]+)$/.exec(part);
    if (m) out.push({ kind: 'field', name: m[2]!, type: m[3]!.trim(), visibility: m[1] ? '+' : '-' });
  }
  return out;
}

function enumValues(body: string, lang: CodeLang): DiagramMember[] {
  // Java enums put methods and fields after the first top-level `;`.
  const list = lang === 'java' ? (splitTopLevel(body, (c) => c === ';')[0] ?? '') : body;
  const out: DiagramMember[] = [];
  for (const part of splitTopLevel(list, (c) => c === ',')) {
    const m = /^(?:(?:#\[[^\n]*\]|@\w+(?:\([^)]*\))?)\s*)*([A-Za-z_]\w*)/.exec(part);
    if (m) out.push({ kind: 'value', name: m[1]!, type: null, visibility: '+' });
  }
  return out;
}

// -- Members -----------------------------------------------------------------------------

interface TypeInfo {
  symbol: SymbolRecord;
  stereotype: string | null;
  members: DiagramMember[];
  /** The type and every symbol declared under it: sources of its CALLS edges. */
  ownIds: number[];
}

function symbolVisibility(s: SymbolRecord, owner: SymbolRecord, read: ReadSource): '+' | '-' | '#' {
  if (s.lang === 'rust') return s.exported || owner.kind === 'interface' || owner.kind === 'trait' ? '+' : '-';
  if (s.lang === 'go') return /^[A-Z]/.test(s.name) ? '+' : '-';
  if (s.lang === 'python') return s.name.startsWith('_') && !s.name.endsWith('__') ? '-' : '+';
  const decl = declText(s, read);
  if (decl === null) return '+';
  const at = decl.indexOf(s.name);
  return visibilityOf(at > 0 ? decl.slice(0, at) : '');
}

function indexedMember(s: SymbolRecord, owner: SymbolRecord, read: ReadSource): DiagramMember | null {
  if (s.kind === 'method' || s.kind === 'function') {
    const sig = splitSignature(s.signature);
    return {
      kind: 'method',
      name: s.name,
      type: sig.ret,
      params: paramList(sig.params)
        .map((p) => paramName(p, s.lang))
        .filter((p) => !/^(self|this|cls|void)$/.test(p)),
      visibility: symbolVisibility(s, owner, read),
    };
  }
  if (s.kind !== 'field' && s.kind !== 'var' && s.kind !== 'const' && s.kind !== 'static') return null;
  let type = splitSignature(s.signature).ret;
  if (!type) {
    const decl = declText(s, read);
    if (decl !== null) {
      if (s.lang === 'java' || s.lang === 'dart') {
        const head = decl.replace(/@\w+(?:\([^)]*\))?/g, ' ').split(new RegExp(`(?<![\\w$])${escapeRegExp(s.name)}(?![\\w$])`))[0] ?? '';
        type = head.replace(/\b(?:private|protected|public|static|final|transient|volatile|late|const|var)\b/g, ' ').trim() || null;
      }
      type ??= constructedType(decl);
    }
  }
  return { kind: 'field', name: s.name, type, visibility: symbolVisibility(s, owner, read) };
}

async function describeType(store: CodeStore, symbol: SymbolRecord, read: ReadSource, outline: (f: string) => Promise<SymbolRecord[]>): Promise<TypeInfo> {
  const direct = await store.membersOf(symbol.id);
  // Rust methods live in `impl` blocks, which are qualifier scopes, not parents.
  if (symbol.lang === 'rust') {
    const prefix = `${symbol.qualified}::`;
    const seen = new Set(direct.map((d) => d.id));
    for (const s of await outline(symbol.file)) {
      if (s.kind === 'method' && !seen.has(s.id) && s.qualified === prefix + s.name) direct.push(s);
    }
    direct.sort((a, b) => a.startLine - b.startLine);
  }

  const members: DiagramMember[] = [];
  const ownIds = [symbol.id];
  let stereotype: string | null = symbol.kind === 'class' ? null : symbol.kind;
  const isTs = symbol.lang === 'typescript';

  for (const s of direct) {
    ownIds.push(s.id);
    // Locals and nested helpers under a method also construct on the owner's behalf.
    if (s.kind === 'method' || s.kind === 'function') ownIds.push(...(await store.membersOf(s.id)).map((m) => m.id));
    const m = indexedMember(s, symbol, read);
    if (m) members.push(m);
    if (isTs && s.name === 'constructor') members.push(...parameterProperties(s.signature));
  }

  const decl = declText(symbol, read);
  if (decl !== null) {
    if (symbol.kind === 'interface' && isTs) {
      const alias = /^\s*(?:export\s+)?(?:declare\s+)?type\s/.test(stripComments(decl).trimStart());
      if (alias) stereotype = 'type';
      // A union/function alias has braces that are not its own member list.
      if (!alias || /^[^=]*=\s*\{/.test(stripComments(decl))) {
        const body = braceBody(decl);
        if (body !== null) members.push(...interfaceMembers(body));
      }
    } else if (symbol.kind === 'enum') {
      const body = braceBody(decl);
      if (body !== null) members.push(...enumValues(body, symbol.lang));
    } else if (symbol.kind === 'struct' && symbol.lang === 'rust') {
      const body = braceBody(decl);
      if (body !== null) members.push(...rustFields(body));
    }
    if (symbol.lang === 'rust' && /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\b/m.test(decl)) stereotype = 'trait';
  }
  return { symbol, stereotype, members, ownIds };
}

// -- Relations ---------------------------------------------------------------------------

const COLLECTION_RE =
  /\[\s*\]|^\s*\[\]|\b(?:Array|ReadonlyArray|Set|ReadonlySet|Map|ReadonlyMap|WeakMap|WeakSet|List|ArrayList|LinkedList|HashSet|HashMap|TreeMap|TreeSet|BTreeMap|BTreeSet|Vec|VecDeque|Collection|Iterable|Queue|Deque|Dictionary)\s*[<[]|\b(?:list|dict|set|tuple)\[|\bmap\[|\bRecord\s*</;

/** Type names a written field type holds. Function types hold nothing. */
function referencedNames(type: string): string[] {
  if (splitTopLevel(type, (c, i) => c === '>' && type[i - 1] === '=').length > 1) return [];
  const cleaned = type
    .replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, ' ')
    .replace(/\btypeof\s+[\w$.]+/g, ' ')
    .replace(/[A-Za-z_$][\w$]*\??\s*:(?!:)/g, ' ');
  const names = cleaned.match(/[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*/g) ?? [];
  return [...new Set(names.map((n) => n.split(/\.|::/).pop()!))];
}

function langFamily(lang: CodeLang): string {
  if (lang === 'javascript') return 'typescript';
  return lang === 'c' ? 'cpp' : lang;
}

/** The one type a written name means: unique in the same file, else unique overall. */
function matchType(name: string, from: SymbolRecord, byName: Map<string, SymbolRecord[]>): SymbolRecord | null {
  const all = (byName.get(name) ?? []).filter((c) => langFamily(c.lang) === langFamily(from.lang));
  const local = all.filter((c) => c.file === from.file);
  if (local.length === 1) return local[0]!;
  return local.length === 0 && all.length === 1 ? all[0]! : null;
}

const RANK: Record<RelationKind, number> = { extends: 0, implements: 0, composition: 3, aggregation: 2, association: 1 };

async function buildRelations(
  store: CodeStore,
  infos: Map<number, TypeInfo>,
  byName: Map<string, SymbolRecord[]>,
  read: ReadSource,
  includeFuzzy: boolean
): Promise<DiagramRelation[]> {
  const usable = (c: EdgeConfidence): boolean => c === 'resolved' || (includeFuzzy && c === 'fuzzy');
  const relations = new Map<string, DiagramRelation>();
  const inherit = (fromId: number, toId: number, kind: 'extends' | 'implements', fuzzy: boolean): void => {
    if (fromId === toId || !infos.has(fromId) || !infos.has(toId)) return;
    const key = `i:${fromId}:${toId}`;
    const prior = relations.get(key);
    if (prior) prior.fuzzy &&= fuzzy;
    else relations.set(key, { kind, fromId, toId, labels: [], many: false, fuzzy });
  };

  const ids = [...infos.keys()];
  for (const e of await store.edgesFrom(ids, ['EXTENDS', 'IMPLEMENTS'])) {
    if (usable(e.confidence)) inherit(e.fromId, e.toId, e.kind === 'EXTENDS' ? 'extends' : 'implements', e.confidence === 'fuzzy');
  }
  // Rust `impl Trait for S` is attributed to the file's module symbol; the
  // implementing type is only named on that line.
  const rustTraits = ids.filter((id) => infos.get(id)!.symbol.lang === 'rust');
  const impls = (await store.edgesTo(rustTraits, ['IMPLEMENTS'])).filter((e) => usable(e.confidence) && !infos.has(e.fromId));
  const sources = await store.getMany(impls.map((e) => e.fromId));
  for (const e of impls) {
    const src = sources.get(e.fromId);
    if (src?.kind !== 'module') continue;
    const line = read(src.file)?.split('\n')[e.line - 1] ?? '';
    const target = /\bimpl\b.*\sfor\s+(?:[\w]+::)*([A-Za-z_]\w*)/.exec(line)?.[1];
    const type = target ? matchType(target, src, byName) : null;
    if (type) inherit(type.id, e.toId, 'implements', e.confidence === 'fuzzy');
  }

  const owners = new Map<number, number>();
  for (const info of infos.values()) for (const id of info.ownIds) owners.set(id, info.symbol.id);
  const calls: EdgeRecord[] = await store.edgesFrom([...owners.keys()], ['CALLS']);
  const targets = await store.getMany(calls.map((c) => c.toId));
  /** "owner:type" → whether every construction site seen is fuzzy. */
  const constructs = new Map<string, boolean>();
  for (const c of calls) {
    if (!usable(c.confidence)) continue;
    const t = targets.get(c.toId);
    // `new Foo()` may land on Foo or, where constructors are named after the class, on Foo.Foo.
    const typeId = t && t.kind === 'method' && t.parentId !== null && infos.get(t.parentId)?.symbol.name === t.name ? t.parentId : c.toId;
    if (!infos.has(typeId)) continue;
    const key = `${owners.get(c.fromId)}:${typeId}`;
    constructs.set(key, (constructs.get(key) ?? true) && c.confidence === 'fuzzy');
  }

  for (const info of infos.values()) {
    for (const f of info.members) {
      if (f.kind !== 'field' || !f.type) continue;
      const many = COLLECTION_RE.test(f.type);
      for (const name of referencedNames(f.type)) {
        const target = matchType(name, info.symbol, byName);
        if (!target || !infos.has(target.id)) continue;
        const built = constructs.get(`${info.symbol.id}:${target.id}`);
        const kind: RelationKind = built !== undefined ? 'composition' : many ? 'aggregation' : 'association';
        const key = `h:${info.symbol.id}:${target.id}`;
        const prior = relations.get(key);
        if (!prior) {
          relations.set(key, { kind, fromId: info.symbol.id, toId: target.id, labels: [f.name], many, fuzzy: built === true });
        } else {
          if (RANK[kind] > RANK[prior.kind]) prior.kind = kind;
          prior.many ||= many;
          if (!prior.labels.includes(f.name)) prior.labels.push(f.name);
        }
      }
    }
  }
  return [...relations.values()];
}

// -- Selection ---------------------------------------------------------------------------

const RESERVED_IDS = new Set(['class', 'classDiagram', 'namespace', 'note', 'style', 'link', 'click', 'callback', 'direction', 'end', 'cssClass', 'classDef']);

function mermaidIds(symbols: SymbolRecord[]): Map<number, string> {
  const used = new Set<string>();
  const out = new Map<number, string>();
  for (const s of symbols) {
    let base = s.name.replace(/\W/g, '_') || 'T';
    if (RESERVED_IDS.has(base) || /^\d/.test(base)) base = `T_${base}`;
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
    used.add(id);
    out.set(s.id, id);
  }
  return out;
}

export function normalizePathPrefix(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '').replace(/^\.$/, '');
}

export async function classDiagram(store: CodeStore, opts: ClassDiagramOptions = {}, readSource?: ReadSource): Promise<ClassDiagramOutcome> {
  const cache = new Map<string, string | null>();
  const read: ReadSource = (p) => {
    if (!cache.has(p)) {
      let text: string | null = null;
      try {
        text = readSource?.(p) ?? null;
      } catch {
        text = null;
      }
      cache.set(p, text);
    }
    return cache.get(p)!;
  };
  const outlines = new Map<string, Promise<SymbolRecord[]>>();
  const outline = (f: string): Promise<SymbolRecord[]> => {
    if (!outlines.has(f)) outlines.set(f, store.outline(f));
    return outlines.get(f)!;
  };

  // Names are matched against every type, so a path filter cannot make an
  // ambiguous name look unique.
  const all = await store.grepSymbols('', { kinds: TYPE_KINDS, limit: Number.MAX_SAFE_INTEGER });
  const byName = new Map<string, SymbolRecord[]>();
  for (const s of all) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);

  const prefix = opts.path ? normalizePathPrefix(opts.path) : '';
  const inScope = all.filter((s) => !prefix || s.file === prefix || s.file.startsWith(`${prefix}/`) || s.file.endsWith(`/${prefix}`));

  let seed: SymbolRecord | null = null;
  if (opts.name) {
    const qualified = inScope.filter((s) => s.qualified === opts.name);
    const hits = qualified.length > 0 ? qualified : inScope.filter((s) => s.name === opts.name);
    if (hits.length === 0) return { error: 'not_found', name: opts.name };
    if (hits.length > 1) return { error: 'ambiguous', name: opts.name, candidates: hits };
    seed = hits[0]!;
  }

  const infos = new Map<number, TypeInfo>();
  for (const s of inScope) infos.set(s.id, await describeType(store, s, read, outline));
  const relations = await buildRelations(store, infos, byName, read, opts.includeFuzzy ?? false);

  const neighbours = new Map<number, number[]>();
  for (const r of relations) {
    if (r.fromId === r.toId) continue;
    neighbours.set(r.fromId, [...(neighbours.get(r.fromId) ?? []), r.toId]);
    neighbours.set(r.toId, [...(neighbours.get(r.toId) ?? []), r.fromId]);
  }
  const degree = (id: number): number => neighbours.get(id)?.length ?? 0;

  // Candidates in priority order: BFS from the seed, else most connected first.
  let ordered: number[];
  if (seed) {
    const seen = new Set([seed.id]);
    ordered = [seed.id];
    let frontier = [seed.id];
    for (let hop = 0; hop < (opts.depth ?? 1) && frontier.length > 0; hop++) {
      const next: number[] = [];
      for (const id of frontier) {
        for (const n of neighbours.get(id) ?? []) {
          if (!seen.has(n)) {
            seen.add(n);
            next.push(n);
          }
        }
      }
      next.sort((a, b) => degree(b) - degree(a));
      ordered.push(...next);
      frontier = next;
    }
  } else {
    ordered = inScope.map((s) => s.id).sort((a, b) => degree(b) - degree(a));
  }

  const limit = opts.limit ?? CLASS_DIAGRAM_DEFAULT_LIMIT;
  const kept = new Set(ordered.slice(0, limit));
  const symbols = inScope.filter((s) => kept.has(s.id));
  const ids = mermaidIds(symbols);
  // Over every type in scope, so a strategy's implementers count even when not drawn.
  const patterns = detectPatterns([...infos.values()], relations);
  const anti = new Map<number, AntiPatternFinding[]>();
  const kinds = ['god_class', 'type_cycle', 'deep_inheritance', 'data_class', 'refused_bequest', 'hub'] as const;
  for (const f of (await antiPatterns(store, { kinds })).findings) if (kept.has(f.symbol.id)) (anti.get(f.symbol.id) ?? anti.set(f.symbol.id, []).get(f.symbol.id)!).push(f);
  return {
    types: symbols.map((s) => {
      const info = infos.get(s.id)!;
      const p = patterns.get(s.id);
      const a = anti.get(s.id);
      return { id: ids.get(s.id)!, symbol: s, stereotype: info.stereotype, members: info.members, ...(p ? { patterns: p } : {}), ...(a ? { antiPatterns: a } : {}) };
    }),
    relations: relations.filter((r) => kept.has(r.fromId) && kept.has(r.toId)),
    omitted: ordered.length - kept.size,
  };
}

/**
 * Likely design patterns of one type, judged among the types of its own
 * directory (enough for a strategy's implementers next to it, cheap to read).
 */
export async function typePatterns(store: CodeStore, seed: SymbolRecord, read?: ReadSource): Promise<PatternHint[]> {
  if (!TYPE_KINDS.includes(seed.kind)) return [];
  const slash = seed.file.lastIndexOf('/');
  const res = await classDiagram(store, { name: seed.qualified, path: slash > 0 ? seed.file.slice(0, slash) : seed.file, depth: 0, limit: 1 }, read);
  if ('error' in res) return [];
  return res.types.find((t) => t.symbol.id === seed.id)?.patterns ?? [];
}

// -- Rendering ---------------------------------------------------------------------------

const TYPE_TEXT_MAX = 60;

/** A written type made safe for a Mermaid member line: no braces, colons, parens or raw generics. */
export function mermaidType(type: string): string {
  let t = stripComments(type)
    .replace(/\bimport\([^()]*\)\./g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/;$/, '');
  if (splitTopLevel(t, (c, i) => c === '>' && t[i - 1] === '=').length > 1) return 'Function';
  // Innermost first, so nested object types collapse entirely.
  while (/\{[^{}]*\}/.test(t)) t = t.replace(/\{[^{}]*\}/g, 'object');
  t = t
    .replace(/::/g, '.')
    .replace(/->/g, ' to ')
    .replace(/[{}:;"`%]/g, '')
    .replace(/\(/g, '[')
    .replace(/\)/g, ']')
    .replace(/[<>]/g, '~')
    .replace(/\s*~\s*/g, '~')
    .replace(/^[|&]\s*/, '')
    .trim();
  if (t.length <= TYPE_TEXT_MAX) return t;
  // Cutting inside a generic would leave an unbalanced `~`.
  return `${t.slice(0, TYPE_TEXT_MAX).replace(/~/g, ' ')}…`;
}

function memberName(name: string): string {
  return name.replace(/[^\w$?]/g, '');
}

function memberLine(m: DiagramMember): string {
  if (m.kind === 'value') return memberName(m.name);
  const type = m.type ? mermaidType(m.type) : '';
  if (m.kind === 'field') return `${m.visibility}${type ? `${type} ` : ''}${memberName(m.name)}`;
  const params = (m.params ?? []).map(memberName).filter(Boolean).join(', ');
  return `${m.visibility}${memberName(m.name)}(${params})${type ? ` ${type}` : ''}`;
}

const ARROWS: Record<RelationKind, string> = { extends: '<|--', implements: '<|..', composition: '*--', aggregation: 'o--', association: '-->' };

export function renderClassDiagram(res: ClassDiagramResult): string {
  const lines = ['classDiagram'];
  const idOf = new Map(res.types.map((t) => [t.symbol.id, t.id]));
  for (const t of res.types) {
    const label = t.id === t.symbol.name ? '' : `["${t.symbol.name.replace(/["\n]/g, '')}"]`;
    const body = [...new Set(t.members.map(memberLine))];
    const tag = [t.stereotype, t.patterns?.length ? patternLabel(t.patterns) : null, t.antiPatterns?.length ? antiPatternLabel(t.antiPatterns) : null].filter(Boolean).join(' · ');
    if (tag) body.unshift(`<<${tag}>>`);
    const max = MEMBERS_SHOWN + (tag ? 1 : 0);
    if (body.length > max) body.splice(max, body.length - max, `… +${body.length - max} more`);
    if (body.length === 0) lines.push(`  class ${t.id}${label}`);
    else lines.push(`  class ${t.id}${label} {`, ...body.map((b) => `    ${b}`), '  }');
  }
  for (const r of res.relations) {
    const from = idOf.get(r.fromId)!;
    const to = idOf.get(r.toId)!;
    const fuzzy = r.fuzzy ? ' [fuzzy]' : '';
    if (r.kind === 'extends' || r.kind === 'implements') {
      lines.push(`  ${to} ${ARROWS[r.kind]} ${from}${fuzzy ? ` :${fuzzy}` : ''}`);
    } else {
      const many = r.many ? ' "*"' : '';
      lines.push(`  ${from} ${ARROWS[r.kind]}${many} ${to} : ${r.labels.map(memberName).join(', ')}${fuzzy}`);
    }
  }
  return lines.join('\n');
}
