import { describe, expect, it } from 'vitest';
import type { CodeStore } from '../../store/graph/codeStore';
import type { EdgeRecord, SymbolRecord } from '../indexer/types';
import { callPaths } from './callPath';

const sym = (id: number): SymbolRecord => ({ id, name: `s${id}`, qualified: `s${id}`, kind: 'function', file: 'a.ts', startLine: id, endLine: id, lang: 'typescript' }) as SymbolRecord;

/** from(1) -> mids -> to(2): `width` equally short paths. */
function fan(width: number): { store: CodeStore; from: SymbolRecord; to: SymbolRecord } {
  const edges: EdgeRecord[] = [];
  for (let i = 0; i < width; i++) {
    edges.push({ fromId: 1, toId: 10 + i, kind: 'CALLS', confidence: 'resolved' } as EdgeRecord);
    edges.push({ fromId: 10 + i, toId: 2, kind: 'CALLS', confidence: 'resolved' } as EdgeRecord);
  }
  const store = {
    edgesFrom: async (ids: number[]) => edges.filter((e) => ids.includes(e.fromId)),
    getMany: async (ids: number[]) => new Map(ids.map((i) => [i, sym(i)])),
  } as unknown as CodeStore;
  return { store, from: sym(1), to: sym(2) };
}
const o = { depth: 5, limit: 2, includeFuzzy: false, includeTests: false };

describe('callPaths overflow', () => {
  it('counts every further path, not just one', async () => {
    const { store, from, to } = fan(7);
    const r = await callPaths(store, from, to, o);
    expect(r.paths).toHaveLength(2);
    expect(r.more).toBe(5);
    expect(r.moreCapped).toBe(false);
  });
  it('reports a lower bound past the probe cap', async () => {
    const { store, from, to } = fan(30);
    const r = await callPaths(store, from, to, { ...o, probeCap: 10 });
    expect(r.more).toBe(10);
    expect(r.moreCapped).toBe(true);
  });
});
