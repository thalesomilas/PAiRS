/**
 * Prose renderers for the CLI's non-tool commands (`pairs stats`, `pairs files`).
 * Code tools render through core/tools/executors.ts; `--json` is only offered
 * for query/stats/coverage/files, whose rows are data rather than answers.
 */

import { EMPTY_INDEX_MESSAGE } from '../../core/tools/executors';
import type { IndexStats } from '../../core/indexer/types';

/** `pairs stats` default output: two lines (totals, top symbol kinds). */
export function renderStatsProse(s: IndexStats): string {
  if (s.files === 0) return EMPTY_INDEX_MESSAGE;
  const when = s.lastIndexedAt ? new Date(s.lastIndexedAt).toISOString().replace(/\.\d+Z$/, 'Z') : 'never';
  const head =
    `${s.files} files, ${s.symbols} symbols, ${s.edges} edges (${(s.fuzzyRate * 100).toFixed(0)}% fuzzy), ` +
    `${s.pendingRefs} unresolved refs (${s.externalRefs} external); indexed ${when}`;
  const kinds = Object.entries(s.byKind)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .slice(0, 8)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  return kinds ? `${head}\nkinds: ${kinds}` : head;
}

/** `pairs files` default output: one path per line, with a count header only when empty. */
export function renderFilesProse(paths: string[]): string {
  return paths.length === 0 ? 'No matching files.' : paths.join('\n');
}
