/**
 * Workspace-containment check shared by every surface that opens a user-named
 * file: the VS Code views (relationsView) and the CLI (`pairs read`). Pure
 * node path logic — no editor imports (G1).
 */

import * as path from 'node:path';

/** True when `abs` lies strictly inside `root` (a file literally named `..foo` is inside). */
export function isInsideRoot(root: string, abs: string): boolean {
  const rel = path.relative(root, abs);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}
