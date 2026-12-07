import { describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';

async function docs(files: Record<string, string>): Promise<Record<string, string | null>> {
  const { store } = await indexProject(files);
  const rows = await store.query(`SELECT qualified, doc FROM Symbol WHERE kind <> 'module'`);
  return Object.fromEntries(rows.map((r) => [String(r.qualified), (r.doc as string | null) || null]));
}

describe('doc comments', () => {
  it('finds them above export, const and interface members', async () => {
    expect(
      await docs({
        'a.ts': [
          '/** Signs in. */', 'export function login(): void {}',
          '// Adds one', '// to "n"', 'export const inc = (n: number): number => n + 1;',
          '/** A box. */', 'export interface Box {', '  /** How wide. */', '  width: number; // in px', '  height: number;', '  /** Draws it. */', '  draw(): void;', '}',
        ].join('\n'),
      })
    ).toMatchObject({ login: 'Signs in.', inc: 'Adds one\nto "n"', Box: 'A box.', 'Box.width': 'How wide.', 'Box.height': null, 'Box.draw': 'Draws it.' });
  });

  it('leaves out notes to tools, rulers and comments further up', async () => {
    expect(
      await docs({
        'a.ts': ['// License.', '', 'export function a(): void {}', '// eslint-disable-next-line', 'export function b(): void {}', '// -----', 'export function c(): void {}', '// Real.', '// @ts-ignore', 'export function d(): void {}'].join('\n'),
      })
    ).toEqual({ a: null, b: null, c: null, d: 'Real.' });
  });

  it('reads Rust doc lines past attributes, C++ templates and Python docstrings', async () => {
    expect(await docs({ 'src/lib.rs': '//! The crate.\n/// Gets it.\n/// Fast.\n#[inline]\npub fn get() {}\n' })).toMatchObject({ get: 'Gets it.\nFast.' });
    expect(await docs({ 'a.cpp': '// Larger one.\ntemplate <typename T>\nT larger(T a, T b) { return a > b ? a : b; }\n' })).toMatchObject({ larger: 'Larger one.' });
    expect(await docs({ 'a.py': '# Not this.\ndef f():\n    """Runs it.\n\n    Slowly.\n    """\n    return 1\n\n# This.\n@cached\ndef g():\n    return 2\n' })).toMatchObject({ f: 'Runs it.\n\nSlowly.', g: 'This.' });
  });
});
