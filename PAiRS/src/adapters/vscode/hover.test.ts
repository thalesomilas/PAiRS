/**
 * "PAiRS insight" hover provider: given a document position, it asks the real
 * index for the symbol under the cursor and renders callers / callees / type
 * sections. The `vscode` module is mocked; the store is real.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { registerInsightHover, type HoverWorkspace } from './hover';

vi.mock('vscode', () => {
  class MarkdownString {
    value = '';
    isTrusted: unknown;
    supportThemeIcons = false;
    supportHtml = false;
    constructor(value?: string, supportHtml?: boolean) {
      this.value = value ?? '';
      this.supportHtml = !!supportHtml;
    }
    appendMarkdown(s: string): this {
      this.value += s;
      return this;
    }
  }
  class Hover {
    constructor(
      public contents: unknown,
      public range?: unknown
    ) {}
  }
  const disposable = () => ({ dispose: () => {} });
  return {
    MarkdownString,
    Hover,
    Position: class {
      constructor(
        public line: number,
        public character: number
      ) {}
    },
    Location: class {
      constructor(
        public uri: unknown,
        public pos: unknown
      ) {}
    },
    Uri: {
      file: (p: string) => ({ fsPath: p, scheme: 'file', toString: () => `file://${p}` }),
      parse: (s: string) => ({ toString: () => s }),
    },
    workspace: {
      getWorkspaceFolder: vi.fn(),
      getConfiguration: () => ({ get: (_key: string, dflt: unknown) => dflt }),
      onDidChangeConfiguration: vi.fn(disposable),
    },
    window: {
      activeTextEditor: undefined,
      onDidChangeActiveTextEditor: vi.fn(disposable),
    },
    commands: { registerCommand: vi.fn(disposable) },
    languages: { registerHoverProvider: vi.fn(disposable) },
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

type Provider = { provideHover: (doc: unknown, pos: unknown, token: unknown) => Promise<{ contents: { value: string } } | null> };

/** A minimal TextDocument: `word` is what getWordRangeAtPosition/getText report. */
function doc(root: string, rel: string, word: string) {
  const fsPath = path.join(root, rel);
  return {
    uri: { scheme: 'file', fsPath, toString: () => `file://${fsPath}` },
    version: 1,
    getWordRangeAtPosition: () => ({ start: { line: 0, character: 0 }, end: { line: 0, character: word.length } }),
    getText: () => word,
  };
}

describe('PAiRS insight hover', () => {
  let store: SqliteCodeStore;
  let root: string;
  let provider: Provider;
  let suppressed = false;

  beforeAll(async () => {
    const built = await indexProject(FILES);
    store = built.store;
    root = built.root;
    const ws: HoverWorkspace = { root, name: 'fixture', store };
    vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({ name: 'fixture', index: 0, uri: {} } as never);
    const context = { subscriptions: [] as unknown[] } as unknown as vscode.ExtensionContext;
    registerInsightHover(context, [ws], () => suppressed);
    provider = vi.mocked(vscode.languages.registerHoverProvider).mock.calls[0]![1] as unknown as Provider;
  });
  afterAll(() => store.dispose());

  const token = { isCancellationRequested: false };

  it('shows callers of a function at the cursor, with the declaration header', async () => {
    // Hover the declaration of lineTotal in pricing.ts (line 6, 1-based).
    const hover = await provider.provideHover(doc(root, 'src/pricing.ts', 'lineTotal'), { line: 5, character: 17 }, token);

    expect(hover).not.toBeNull();
    const md = hover!.contents.value;
    expect(md).toContain('lineTotal');
    expect(md).toContain('src/pricing.ts:6');
    expect(md).toContain('Callers');
    expect(md).toContain('Cart.subtotal');
  });

  it('returns nothing for files PAiRS does not index', async () => {
    const hover = await provider.provideHover(doc(root, 'README.md', 'lineTotal'), { line: 0, character: 0 }, token);
    expect(hover).toBeNull();
  });

  it('returns nothing for a word with no indexed symbol', async () => {
    const hover = await provider.provideHover(doc(root, 'src/cart.ts', 'console'), { line: 4, character: 4 }, token);
    expect(hover).toBeNull();
  });

  it('steps aside while the Relations window is showing the same information', async () => {
    suppressed = true;
    try {
      const hover = await provider.provideHover(doc(root, 'src/pricing.ts', 'lineTotal'), { line: 5, character: 17 }, token);
      expect(hover).toBeNull();
    } finally {
      suppressed = false;
    }
  });
});
