/**
 * Command handlers the Command Palette / status bar invoke: "PAiRS: Find
 * Symbol" (input box → quick pick → jump to declaration) and "PAiRS: Show
 * Menu" (quick pick → run an action). The `vscode` module is mocked; the
 * store is real (indexed from a fixture through the actual pipeline).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { findSymbol, showMenu } from './extension';

vi.mock('vscode', () => ({
  Selection: class {
    constructor(
      public startLine: number,
      public startChar: number,
      public endLine: number,
      public endChar: number
    ) {}
  },
  Range: class {
    constructor(
      public startLine: number,
      public startChar: number,
      public endLine: number,
      public endChar: number
    ) {}
  },
  TextEditorRevealType: { InCenter: 2 },
  Uri: { file: (p: string) => ({ fsPath: p, scheme: 'file', toString: () => `file://${p}` }) },
  window: {
    showInputBox: vi.fn(),
    showQuickPick: vi.fn(),
    showInformationMessage: vi.fn(),
    showTextDocument: vi.fn(),
  },
  workspace: { openTextDocument: vi.fn(), getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
  commands: { executeCommand: vi.fn() },
}));

const FILES = {
  'src/pricing.ts': [
    'export interface LineItem {',
    '  sku: string;',
    '  qty: number;',
    '  unitPrice: number;',
    '}',
    '',
    'export function applyDiscount(total: number, code: string): number {',
    "  if (code === 'SUMMER10') return total * 0.9;",
    '  return total;',
    '}',
    '',
    'export function lineTotal(item: LineItem): number {',
    '  return item.qty * item.unitPrice;',
    '}',
    '',
  ].join('\n'),
  'src/cart.ts': [
    "import { LineItem, lineTotal, applyDiscount } from './pricing';",
    '',
    'export class Cart {',
    '  private items: LineItem[] = [];',
    '  subtotal(): number {',
    '    return this.items.reduce((sum, item) => sum + lineTotal(item), 0);',
    '  }',
    "  total(code = ''): number {",
    '    return applyDiscount(this.subtotal(), code);',
    '  }',
    '}',
    '',
  ].join('\n'),
};

type Ws = Parameters<typeof findSymbol>[0];

describe('PAiRS: Find Symbol', () => {
  let store: SqliteCodeStore;
  let root: string;
  let ws: Ws;

  beforeAll(async () => {
    const built = await indexProject(FILES);
    store = built.store;
    root = built.root;
    ws = { root, name: 'fixture', store } as unknown as Ws;
  });
  afterAll(() => store.dispose());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('jumps to the declaration of the chosen symbol', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('lineTotal');
    vi.mocked(vscode.window.showQuickPick).mockImplementation(async (items) => (items as unknown[])[0] as never);
    const editor = { selection: undefined as unknown, revealRange: vi.fn() };
    vi.mocked(vscode.window.showTextDocument).mockResolvedValue(editor as never);
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue({} as never);

    await findSymbol(ws);

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(
      expect.objectContaining({ fsPath: path.join(root, 'src', 'pricing.ts') })
    );
    // `lineTotal` is declared on line 12 (1-based) → selection is 0-based line 11.
    expect(editor.selection).toMatchObject({ startLine: 11, startChar: 0 });
    expect(editor.revealRange).toHaveBeenCalled();
  });

  it('offers the match with its kind and location as the quick-pick description', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('lineTotal');
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);

    await findSymbol(ws);

    const [items] = vi.mocked(vscode.window.showQuickPick).mock.calls[0]!;
    expect(items).toEqual([
      expect.objectContaining({ label: 'lineTotal', description: 'function  src/pricing.ts:12' }),
    ]);
  });

  it('reports a clear message when nothing matches', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('doesNotExist');

    await findSymbol(ws);

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('No symbol named "doesNotExist".');
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
  });

  it('does nothing when the input box is cancelled', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue(undefined);

    await findSymbol(ws);

    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
  });
});

describe('PAiRS: Show Menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs the action the user picks', async () => {
    vi.mocked(vscode.window.showQuickPick).mockImplementation(
      async (items) => (items as Array<{ label: string }>).find((i) => i.label.includes('Find symbol')) as never
    );

    await showMenu();

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('pairs.findSymbol');
  });

  it('lists every PAiRS action', async () => {
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);

    await showMenu();

    const [items] = vi.mocked(vscode.window.showQuickPick).mock.calls[0]!;
    const labels = (items as Array<{ label: string }>).map((i) => i.label.replace(/^\$\([^)]+\)\s*/, ''));
    expect(labels).toEqual([
      'Re-index',
      'Rebuild index from scratch',
      'Find symbol',
      'Show module map',
      'Test coverage report',
      'Show Relations window',
      'Open Live Changes',
      'Enable Live Changes',
      'Export diagram',
      'Show log',
    ]);
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
});
