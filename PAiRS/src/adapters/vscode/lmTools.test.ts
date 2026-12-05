/**
 * Copilot / agent-mode integration: PAiRS registers each analysis tool with
 * VS Code's native Language Model Tools API (`vscode.lm.registerTool`), named
 * `pairs_<tool>`. Copilot Agent mode calls them through that API, so this test
 * checks the registration surface and the invoke path end to end: the handler
 * receives the model's JSON input, runs the real executor over an indexed
 * fixture, and returns a LanguageModelToolResult with text.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { codeToolSchemas } from '../../core/tools/tools';
import { registerLmTools } from './extension';

type Registered = { name: string; impl: { invoke: (o: { input: unknown }) => Promise<{ parts: Array<{ value: string }> }> } };

vi.mock('vscode', () => {
  class LanguageModelTextPart {
    constructor(public value: string) {}
  }
  class LanguageModelToolResult {
    constructor(public parts: unknown[]) {}
  }
  return {
    LanguageModelTextPart,
    LanguageModelToolResult,
    lm: { registerTool: vi.fn(() => ({ dispose: () => {} })) },
    workspace: {
      getConfiguration: vi.fn(() => ({ get: (_key: string, dflt: unknown) => dflt })),
    },
  };
});

const FILES = {
  'src/pricing.ts': [
    'export function applyDiscount(total: number, code: string): number {',
    "  if (code === 'SUMMER10') return total * 0.9;",
    '  return total;',
    '}',
    '',
    'export function lineTotal(qty: number, unitPrice: number): number {',
    '  return qty * unitPrice;',
    '}',
    '',
  ].join('\n'),
  'src/cart.ts': [
    "import { lineTotal, applyDiscount } from './pricing';",
    '',
    'export class Cart {',
    '  subtotal(): number {',
    '    return lineTotal(2, 9.5);',
    '  }',
    "  total(code = ''): number {",
    '    return applyDiscount(this.subtotal(), code);',
    '  }',
    '}',
    '',
  ].join('\n'),
};

describe('Copilot / Language Model Tools integration', () => {
  let store: SqliteCodeStore;
  let root: string;
  let registered: Registered[];

  beforeAll(async () => {
    const built = await indexProject(FILES);
    store = built.store;
    root = built.root;
    const ws = { root, name: 'fixture', store, indexer: {}, parsers: {}, filter: {}, pairsDir: root } as any;
    registerLmTools([ws]);
    registered = vi.mocked(vscode.lm.registerTool).mock.calls.map(([name, impl]) => ({ name, impl: impl as any }));
  });
  afterAll(() => store.dispose());

  const tool = (name: string) => registered.find((t) => t.name === name)!;

  it('registers every analysis tool under the pairs_ prefix', () => {
    expect(registered.map((t) => t.name).sort()).toEqual(Object.keys(codeToolSchemas).map((k) => `pairs_${k}`).sort());
  });

  it('leaves out tools listed in pairs.disabledTools', () => {
    vi.mocked(vscode.lm.registerTool).mockClear();
    vi.mocked(vscode.workspace.getConfiguration).mockReturnValueOnce({ get: (_k: string, d: unknown) => ['analyze', 'rename_symbol'] } as never);
    const ws = { root, name: 'fixture', store, indexer: {}, parsers: {}, filter: {}, pairsDir: root } as any;
    registerLmTools([ws]);
    const names = vi.mocked(vscode.lm.registerTool).mock.calls.map(([n]) => n);
    expect(names).not.toContain('pairs_analyze');
    expect(names).not.toContain('pairs_rename_symbol');
    expect(names).toHaveLength(Object.keys(codeToolSchemas).length - 2);
  });

  it('invokes find_symbol with the model’s input and returns the result as text', async () => {
    const res = await tool('pairs_find_symbol').impl.invoke({ input: { name: 'lineTotal' } });
    expect(res.parts).toHaveLength(1);
    expect(res.parts[0]!.value).toContain('lineTotal');
    expect(res.parts[0]!.value).toContain('src/pricing.ts');
  });

  it('answers malformed input with an error the model can read, not a throw', async () => {
    const res = await tool('pairs_find_symbol').impl.invoke({ input: { nope: true } });
    expect(res.parts[0]!.value).toMatch(/^Error:/);
  });

  it('reports the open folders when the requested workspaceFolder does not exist', async () => {
    const res = await tool('pairs_find_symbol').impl.invoke({ input: { name: 'lineTotal', workspaceFolder: 'missing' } });
    expect(res.parts[0]!.value).toBe('Error: no open workspace folder named "missing". Open folders: fixture');
  });
});
