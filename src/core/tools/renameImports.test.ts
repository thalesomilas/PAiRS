import { describe, expect, it } from 'vitest';
import { renameInImports } from './renameImports';

const run = (file: string, text: string, target = 'src/a.ts') => renameInImports(file, text, target, 'old', 'next');

describe('renameInImports', () => {
  it('rewrites a multi-line import from the declaring file only', () => {
    const r = run('src/b.ts', "import {\n  old,\n} from './a';\nimport { old as o } from './other';\n");
    expect(r.text).toBe("import {\n  next,\n} from './a';\nimport { old as o } from './other';\n");
    expect(r.lines).toEqual([2]);
    expect(r.forwards).toBe(false);
  });

  it('keeps a public alias and stops forwarding there', () => {
    const r = run('src/c.ts', "export { old as pub } from './a';\n");
    expect(r.text).toBe("export { next as pub } from './a';\n");
    expect(r.forwards).toBe(false);
  });

  it('forwards through re-exports', () => {
    expect(run('src/c.ts', "export { old } from './a.js';\n").forwards).toBe(true);
    expect(run('src/c.ts', "export * from './a';\n").forwards).toBe(true);
  });

  it('rewrites a local export list in the declaring file', () => {
    expect(run('src/a.ts', 'function old() {}\nexport { old };\n').text).toBe('function old() {}\nexport { next };\n');
  });

  it('rewrites a Python from-import', () => {
    const r = run('pkg/b.py', 'from .a import x, old\n', 'pkg/a.py');
    expect(r.text).toBe('from .a import x, next\n');
  });
});
