/**
 * Recordings are JSON Lines: a header, then one {@link Scene} per line, so a
 * session can be appended to cheaply and survives a crash. They hold names,
 * signatures, paths and first doc sentences — never source code.
 *
 * Pure: file access stays with the adapter.
 */

import type { Scene } from './capture';

export const RECORDING_VERSION = 1;
export const RECORDING_EXT = '.jsonl';

export interface RecordingHeader {
  pairsRecording: number;
  startedAt: number;
}

export const recordingName = (startedAt: number): string => `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}${RECORDING_EXT}`;
export const headerLine = (startedAt: number): string => `${JSON.stringify({ pairsRecording: RECORDING_VERSION, startedAt })}\n`;
/** `edit` quotes source code and stays out. */
export const sceneLine = (scene: Scene): string => `${JSON.stringify(scene, (k, v: unknown) => (k === 'edit' ? undefined : v))}\n`;

function isScene(v: unknown): v is Scene {
  const s = v as Partial<Scene> | null;
  if (!s || s.v !== 1 || typeof s.id !== 'string' || typeof s.at !== 'number') return false;
  if (![s.files, s.nodes, s.links, s.affected, s.writing].every(Array.isArray)) return false;
  const keys = new Set(s.nodes!.map((n) => (typeof n?.key === 'string' && typeof n.file === 'string' && typeof n.qualified === 'string' ? n.key : undefined)));
  return !keys.has(undefined) && s.links!.every((l) => keys.has(l?.from) && keys.has(l?.to)) && s.affected!.every((a) => keys.has(a?.key));
}

export function parseRecording(text: string): { header: RecordingHeader; scenes: Scene[]; skipped: number } | { error: string } {
  const lines = text.split('\n').filter((l) => l.trim());
  const parse = (l: string): unknown => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  };
  const header = parse(lines[0] ?? '') as RecordingHeader | null;
  if (typeof header?.pairsRecording !== 'number') return { error: 'This is not a PAiRS recording.' };
  if (header.pairsRecording !== RECORDING_VERSION) return { error: `Unsupported recording version ${header.pairsRecording}.` };
  const scenes = lines.slice(1).map(parse).filter(isScene);
  return { header, scenes, skipped: lines.length - 1 - scenes.length };
}

/** Which recordings to delete, oldest first, to fit `maxBytes`. `keep` is never deleted. */
export function planRetention(files: readonly { name: string; size: number }[], maxBytes: number, keep?: string): string[] {
  let total = files.reduce((n, f) => n + f.size, 0);
  const drop: string[] = [];
  for (const f of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    if (total <= maxBytes) break;
    if (f.name === keep) continue;
    drop.push(f.name);
    total -= f.size;
  }
  return drop;
}
