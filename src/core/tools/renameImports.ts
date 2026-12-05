/**
 * Import and re-export statements naming a renamed symbol. They carry no edge
 * to the symbol itself (an import's edge targets the module), so rename finds
 * them in the text of the files that depend on the declaring one.
 *
 * Covers JavaScript/TypeScript (`import … from`, `export … from`, local
 * `export { … }`) and Python (`from … import …`).
 */

import { importCandidatePaths } from '../../store/graph/importPath';

const JS_FILE = /\.[cm]?[jt]sx?$/;
const PY_FILE = /\.pyi?$/;
const JS_FROM = /^[ \t]*(import|export)(?![\w$])([^;'"]*?)\bfrom\s*(['"])([^'"\n]+)\3/dgm;
const JS_LOCAL_EXPORT = /^[ \t]*export(?:\s+type)?\s*\{([^}]*)\}(?!\s*from\b)/dgm;
const PY_FROM = /^[ \t]*from[ \t]+([.\w]+)[ \t]+import\b[ \t]*(\([^)]*\)|(?:[^\n]*\\\r?\n)*[^\n]*)/dgm;

export interface ImportRewrite {
  text: string;
  /** 1-based lines that were changed. */
  lines: number[];
  /** True when `file` passes the old name on, so its own importers need the same treatment. */
  forwards: boolean;
}

interface Clause {
  start: number;
  end: number;
  /** Whether an unaliased mention makes the name importable from this file. */
  reExports: boolean;
}

/** Rewrite `oldName` in the statements of `file` that import it from `target`, or (JS) export it locally. */
export function renameInImports(file: string, text: string, target: string, oldName: string, newName: string): ImportRewrite {
  const clauses: Clause[] = [];
  let forwards = false;
  const fromTarget = (specifier: string): boolean => file !== target && importCandidatePaths(file, specifier).includes(target);

  if (JS_FILE.test(file)) {
    for (const m of text.matchAll(JS_FROM)) {
      if (!fromTarget(m[4]!)) continue;
      const reExports = m[1] === 'export';
      if (reExports && /^\s*(?:type\s+)?\*\s*$/.test(m[2]!)) forwards = true;
      const [start, end] = m.indices![2]!;
      clauses.push({ start, end, reExports });
    }
    // `export { name }` only concerns a file that declares or imported the name.
    if (file === target || clauses.length > 0) {
      for (const m of text.matchAll(JS_LOCAL_EXPORT)) {
        const [start, end] = m.indices![1]!;
        clauses.push({ start, end, reExports: true });
      }
    }
  } else if (PY_FILE.test(file)) {
    for (const m of text.matchAll(PY_FROM)) {
      if (!fromTarget(m[1]!)) continue;
      if (m[2]!.trim() === '*') forwards = true;
      const [start, end] = m.indices![2]!;
      clauses.push({ start, end, reExports: true });
    }
  }

  const escaped = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Not after `as`: that is a local or public alias, not the imported symbol.
  const name = new RegExp(`(?<![\\w$.])(?<!\\bas\\s+)${escaped}(?![\\w$])`, 'g');
  const lines: number[] = [];
  let out = '';
  let done = 0;
  for (const c of clauses.sort((a, b) => a.start - b.start)) {
    if (c.start < done) continue;
    const clause = text.slice(c.start, c.end);
    const replaced = clause.replace(name, (found: string, offset: number) => {
      lines.push(text.slice(0, c.start + offset).split('\n').length);
      if (c.reExports && !/^\s+as\b/.test(clause.slice(offset + found.length))) forwards = true;
      return newName;
    });
    out += text.slice(done, c.start) + replaced;
    done = c.end;
  }
  return { text: out + text.slice(done), lines, forwards };
}
