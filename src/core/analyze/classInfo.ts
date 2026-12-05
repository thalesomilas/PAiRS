/**
 * classInfo: a type's whole neighbourhood in one structure: ancestors,
 * subtypes, members, and users (who references the type or its members).
 * Pure core: CodeStore interface only.
 */

import type { CodeStore } from '../../store/graph/codeStore';
import type { EdgeKind, SymbolRecord } from '../indexer/types';
import { hierarchy, type HierarchyNode } from './hierarchy';

export interface ClassUser {
  symbol: SymbolRecord;
  /** Site line in the user's file (first one when several). */
  line: number;
  fuzzy: boolean;
  /** How it uses the type. */
  via: 'type' | 'call' | 'read' | 'write';
}

export interface ClassInfo {
  seed: SymbolRecord;
  ancestors: HierarchyNode[];
  descendants: HierarchyNode[];
  members: SymbolRecord[];
  users: ClassUser[];
}

const TYPE_USE: EdgeKind[] = ['OF_TYPE', 'PARAM', 'RETURNS', 'REFERENCES', 'DEPENDS_ON', 'CALLS', 'READS', 'WRITES'];
const MEMBER_USE: EdgeKind[] = ['CALLS', 'READS', 'WRITES'];

const viaOf = (k: EdgeKind): ClassUser['via'] => (k === 'CALLS' ? 'call' : k === 'READS' ? 'read' : k === 'WRITES' ? 'write' : 'type');

export async function classInfo(store: CodeStore, id: number, depth: number, includeFuzzy: boolean): Promise<ClassInfo | null> {
  const h = await hierarchy(store, id, depth);
  if (!h) return null;
  const members = await store.membersOf(id);
  const memberIds = new Set(members.map((m) => m.id));
  const [typeEdges, memberEdges] = await Promise.all([
    store.edgesTo([id], TYPE_USE),
    memberIds.size > 0 ? store.edgesTo([...memberIds], MEMBER_USE) : Promise.resolve([]),
  ]);
  const byUser = new Map<number, { line: number; fuzzy: boolean; via: ClassUser['via'] }>();
  for (const e of [...typeEdges, ...memberEdges]) {
    const fuzzy = e.confidence === 'fuzzy';
    if (!includeFuzzy && fuzzy) continue;
    // The class itself and its own members are not "users".
    if (e.fromId === id || memberIds.has(e.fromId)) continue;
    const prior = byUser.get(e.fromId);
    if (!prior || (prior.fuzzy && !fuzzy)) byUser.set(e.fromId, { line: e.line, fuzzy, via: viaOf(e.kind) });
  }
  const syms = await store.getMany([...byUser.keys()]);
  const users: ClassUser[] = [];
  for (const [uid, u] of byUser) {
    const s = syms.get(uid);
    if (s) users.push({ symbol: s, ...u });
  }
  users.sort((a, b) => a.symbol.file.localeCompare(b.symbol.file, 'en') || a.line - b.line);
  const ok = (n: HierarchyNode): boolean => includeFuzzy || n.confidence === 'resolved';
  return { seed: h.seed, ancestors: h.ancestors.filter(ok), descendants: h.descendants.filter(ok), members, users };
}
