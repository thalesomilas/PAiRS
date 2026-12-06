/**
 * Multi-root routing for the Language Model Tools: tools take no workspace
 * folder parameter, so a call goes to the folder its `path`/`pathPrefix`
 * points into, else to the first folder. No `vscode` import (G1).
 */

import * as path from 'node:path';

export interface FolderRoot {
  name: string;
  root: string;
}

const PATH_KEYS = ['path', 'pathPrefix'] as const;

const toPosix = (p: string): string => p.split(path.sep).join('/');

/**
 * Picks the folder for one tool call, in order: an absolute path under a
 * folder's root (rewritten workspace-relative), a relative path that exists
 * under a folder, a `<folderName>/...` prefix (stripped), else the first folder.
 */
export function routeToFolder<F extends FolderRoot, T extends object>(
  folders: readonly F[],
  input: T,
  exists: (abs: string) => boolean
): { folder: F; input: T } {
  const first = folders[0]!;
  if (folders.length <= 1) return { folder: first, input };
  const fields = input as Record<string, unknown>;
  for (const key of PATH_KEYS) {
    const value = fields[key];
    if (typeof value !== 'string' || value === '') continue;
    const swap = (folder: F, rel: string): { folder: F; input: T } => ({ folder, input: { ...input, [key]: rel } });
    if (path.isAbsolute(value)) {
      for (const f of folders) {
        const rel = path.relative(f.root, value);
        if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) return swap(f, toPosix(rel));
      }
      continue;
    }
    const hit = folders.find((f) => exists(path.join(f.root, value)));
    if (hit) return { folder: hit, input };
    const slashed = value.replace(/\\/g, '/');
    const named = folders.find((f) => slashed.startsWith(`${f.name}/`));
    if (named) return swap(named, slashed.slice(named.name.length + 1));
  }
  return { folder: first, input };
}
