/** Who uses each declaration of a file: the numbers shown above functions and types. Resolved edges only. */

import type { CodeStore } from '../../store/graph/codeStore';
import type { SymbolKind } from '../indexer/types';

export interface UseSite {
  file: string;
  /** 1-based line of the reference. */
  line: number;
}

export interface SymbolUses {
  name: string;
  kind: SymbolKind;
  line: number;
  callers: number;
  subtypes: number;
  sites: UseSite[];
}

export async function callerCounts(store: CodeStore, file: string): Promise<SymbolUses[]> {
  const rows = await store.query(
    `SELECT b.id AS id, b.name AS name, b.kind AS kind, b.startLine AS startLine,
            e.kind AS edge, a.id AS src, a.file AS srcFile, e.line AS line
     FROM Symbol b
     JOIN Edge e ON e.dst = b.id AND e.kind IN ('CALLS', 'EXTENDS', 'IMPLEMENTS') AND e.confidence = 'resolved'
     JOIN Symbol a ON a.id = e.src
     WHERE b.file = ? AND b.kind IN ('function', 'method', 'macro', 'class', 'struct', 'interface', 'trait')
     ORDER BY b.startLine, a.file, e.line`,
    { file }
  );
  const out = new Map<number, SymbolUses & { callerIds: Set<number>; subIds: Set<number> }>();
  for (const r of rows) {
    const id = Number(r.id);
    let u = out.get(id);
    if (!u) {
      u = { name: String(r.name), kind: r.kind as SymbolKind, line: Number(r.startLine), callers: 0, subtypes: 0, sites: [], callerIds: new Set(), subIds: new Set() };
      out.set(id, u);
    }
    (r.edge === 'CALLS' ? u.callerIds : u.subIds).add(Number(r.src));
    u.sites.push({ file: String(r.srcFile), line: Number(r.line) });
  }
  return [...out.values()].map(({ callerIds, subIds, ...u }) => ({ ...u, callers: callerIds.size, subtypes: subIds.size }));
}

export function usesTitle(u: Pick<SymbolUses, 'callers' | 'subtypes'>): string {
  const parts: string[] = [];
  if (u.callers) parts.push(`${u.callers} ${u.callers === 1 ? 'caller' : 'callers'}`);
  if (u.subtypes) parts.push(`${u.subtypes} ${u.subtypes === 1 ? 'subtype' : 'subtypes'}`);
  return parts.join(' · ');
}
