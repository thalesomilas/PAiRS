import { describe, expect, it } from 'vitest';
import { renderFilesProse, renderStatsProse } from './prose';

describe('prose renderers for stats/files', () => {
  const stats = {
    files: 3,
    symbols: 20,
    edges: 10,
    pendingRefs: 4,
    unresolvedRatio: 0.28,
    externalRefs: 4,
    resolvableMisses: 0,
    fuzzyRate: 0.1,
    lastIndexedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    byKind: { function: 12, class: 3 },
  };
  it('renders stats in at most two lines', () => {
    const out = renderStatsProse(stats);
    expect(out.split('\n').length).toBeLessThanOrEqual(2);
    expect(out).toContain('3 files, 20 symbols, 10 edges (10% fuzzy)');
    expect(out).toContain('function 12');
  });
  it('renders an empty index as the empty-index message', () => {
    expect(renderStatsProse({ ...stats, files: 0 })).toMatch(/empty/);
  });
  it('renders files one per line', () => {
    expect(renderFilesProse(['a.svg', 'b.svg'])).toBe('a.svg\nb.svg');
    expect(renderFilesProse([])).toBe('No matching files.');
  });
});
