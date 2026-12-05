/**
 * Design-pattern hints from the class-diagram facts (members, inheritance,
 * has-a relations). Structural and name-based, so a hint is "likely", never a
 * promise: callers label it so, like fuzzy edges.
 *
 * Pure: no store, no source reads.
 */

import { escapeRegExp } from './regex';
import type { DiagramMember, DiagramRelation } from './classDiagram';
import type { SymbolRecord } from '../indexer/types';

export type PatternName = 'Singleton' | 'Builder' | 'Factory' | 'Strategy' | 'Decorator' | 'Proxy' | 'Composite' | 'Observer' | 'Adapter';

export interface PatternHint {
  pattern: PatternName;
  /** Why, in a few words. */
  evidence: string;
}

export interface PatternInput {
  symbol: SymbolRecord;
  stereotype: string | null;
  members: DiagramMember[];
}

const CTOR = new Set(['constructor', '__init__', 'new', 'init']);
const isCtor = (m: DiagramMember, owner: string): boolean => m.kind === 'method' && (CTOR.has(m.name) || m.name === owner);
/** The written type names `name` (whole word, generics and pointers aside). */
const names = (type: string | null, name: string): boolean => !!type && new RegExp(`(^|[^\\w$])${escapeRegExp(name)}([^\\w$]|$)`).test(type);

const LISTENERS = /listener|observer|subscriber|handler|callback|watcher/i;
const SUBSCRIBE = /^(subscribe|on|addListener|addEventListener|add\w*(Listener|Observer|Handler)|register\w*|attach|watch)$/i;
const NOTIFY = /^(notify|emit|fire|publish|dispatch|broadcast|trigger)\w*$/i;
const CREATE = /^(create|make|build|produce)[A-Z_]\w*$/;

export function detectPatterns(types: readonly PatternInput[], relations: readonly DiagramRelation[]): Map<number, PatternHint[]> {
  const byId = new Map(types.map((t) => [t.symbol.id, t]));
  const subtypes = new Map<number, number>();
  const supers = new Map<number, number[]>();
  const hasA = new Map<number, DiagramRelation[]>();
  for (const r of relations) {
    if (r.fromId === r.toId && (r.kind === 'extends' || r.kind === 'implements')) continue;
    if (r.kind === 'extends' || r.kind === 'implements') {
      subtypes.set(r.toId, (subtypes.get(r.toId) ?? 0) + 1);
      supers.set(r.fromId, [...(supers.get(r.fromId) ?? []), r.toId]);
    } else {
      hasA.set(r.fromId, [...(hasA.get(r.fromId) ?? []), r]);
    }
  }
  /** A real abstraction with at least `min` implementations in scope (type aliases and unions are not). */
  const abstraction = (id: number, min: number): boolean => {
    const t = byId.get(id);
    if (!t || t.stereotype === 'type' || t.symbol.kind === 'enum') return false;
    return (subtypes.get(id) ?? 0) >= min;
  };
  const nameOf = (id: number): string => byId.get(id)?.symbol.name ?? '?';

  const out = new Map<number, PatternHint[]>();
  for (const t of types) {
    if (t.symbol.kind === 'enum') continue;
    const own = t.symbol.name;
    const hints: PatternHint[] = [];
    const add = (pattern: PatternName, evidence: string): void => {
      if (!hints.some((h) => h.pattern === pattern)) hints.push({ pattern, evidence });
    };
    const methods = t.members.filter((m) => m.kind === 'method');
    const fields = t.members.filter((m) => m.kind === 'field');
    const ups = supers.get(t.symbol.id) ?? [];
    const has = hasA.get(t.symbol.id) ?? [];

    // Singleton: a non-public constructor, or an own-typed instance accessor.
    const hiddenCtor = methods.some((m) => isCtor(m, own) && m.visibility !== '+');
    const selfField = fields.find((f) => names(f.type, own) && /instance|shared|singleton|default/i.test(f.name));
    const selfGetter = methods.find((m) => /^(get_?)?instance$|^shared\w*$|^getDefault$/i.test(m.name) && (m.type === null || names(m.type, own)));
    if (selfGetter || (selfField && hiddenCtor)) {
      add('Singleton', `${selfGetter ? `${selfGetter.name}()` : selfField!.name} gives the one ${own}${hiddenCtor ? ', constructor hidden' : ''}`);
    }

    // Builder: a build() plus setters that return the builder.
    const fluent = methods.filter((m) => !isCtor(m, own) && names(m.type, own));
    const build = methods.find((m) => /^build$/i.test(m.name));
    if ((build && fluent.length >= 2) || (/Builder$/.test(own) && build)) add('Builder', `${fluent.length} chained setters and ${build!.name}()`);

    // Factory: named so, or creating methods returning an abstraction.
    const creates = methods.filter((m) => CREATE.test(m.name) && m.type && types.some((o) => o.symbol.id !== t.symbol.id && abstraction(o.symbol.id, 1) && names(m.type, o.symbol.name)));
    if (/Factory$/.test(own) && t.symbol.kind !== 'interface') add('Factory', 'named a factory');
    else if (creates.length > 0 && !build) add('Factory', `${creates[0]!.name}() returns an abstraction`);

    // Only classes with behaviour pick strategies; a data shape holding an interface does not.
    const behaves = t.symbol.kind !== 'interface' && t.stereotype !== 'type' && methods.length > 0;
    for (const r of has) {
      const target = r.toId;
      const field = r.labels[0] ?? '';
      if (ups.includes(target)) {
        if (r.many) add('Composite', `is a ${nameOf(target)} and holds many (${field})`);
        else if (/Proxy$/.test(own)) add('Proxy', `stands in for a ${nameOf(target)} (${field})`);
        else add('Decorator', `is a ${nameOf(target)} and wraps one (${field})`);
      } else if (behaves && !r.many && abstraction(target, 2)) {
        add('Strategy', `delegates to a swappable ${nameOf(target)} (${field})`);
      }
    }

    // Adapter: named so, implements something, wraps something else.
    if (/Adapter$/.test(own) && ups.length > 0 && has.some((r) => !ups.includes(r.toId))) {
      add('Adapter', `adapts ${nameOf(has.find((r) => !ups.includes(r.toId))!.toId)} to ${nameOf(ups[0]!)}`);
    }

    // Observer: keeps listeners and notifies them.
    const listeners = fields.find((f) => LISTENERS.test(f.name));
    const sub = methods.find((m) => SUBSCRIBE.test(m.name));
    const notify = methods.find((m) => NOTIFY.test(m.name));
    if (notify && (listeners || sub)) add('Observer', `${sub ? `${sub.name}()` : listeners!.name} + ${notify.name}()`);

    if (hints.length > 0) out.set(t.symbol.id, hints);
  }
  return out;
}

/** `Singleton, Strategy` for a stereotype line. */
export const patternLabel = (hints: readonly PatternHint[]): string => hints.map((h) => h.pattern).join(', ');

/** `Singleton (instance() gives the one X); …` for prose. */
export const patternProse = (hints: readonly PatternHint[]): string => hints.map((h) => `${h.pattern} (${h.evidence})`).join('; ');
