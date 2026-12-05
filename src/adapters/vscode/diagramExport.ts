/** "PAiRS: Export Diagram": class diagram, call graph or module map as Mermaid, in a new Markdown document. */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { classDiagram, renderClassDiagram, type ClassDiagramOptions } from '../../core/analyze/classDiagram';
import { callGraphMermaid, moduleMapMermaid } from '../../core/analyze/mermaidExport';
import { moduleMap } from '../../core/analyze/moduleMap';
import { relationGraph } from '../../core/analyze/relationGraph';
import { resolveSymbolAt } from '../../core/analyze/symbolInsight';
import type { HoverWorkspace } from './hover';

export const EXPORT_COMMAND = 'pairs.exportDiagram';

type Made = { title: string; mermaid: string } | { problem: string };
type Item = vscode.QuickPickItem & { make: () => Promise<Made> };

async function classes(ws: HoverWorkspace, title: string, opts: ClassDiagramOptions): Promise<Made> {
  const read = (rel: string): string | null => {
    try {
      return fs.readFileSync(path.join(ws.root, rel), 'utf8');
    } catch {
      return null;
    }
  };
  const res = await classDiagram(ws.store, opts, read);
  if ('error' in res) return { problem: res.error === 'ambiguous' ? `several types are named ${opts.name}.` : `${opts.name} is not a type in the index.` };
  if (res.types.length === 0) return { problem: 'there are no types there.' };
  return { title, mermaid: renderClassDiagram(res) };
}

export function registerDiagramExport(context: vscode.ExtensionContext, workspaces: readonly HoverWorkspace[]): void {
  async function run(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const folder = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri);
    const active = folder && workspaces.find((w) => w.name === folder.name);
    const ws = active ?? workspaces[0];
    if (!ws) return;

    const items: Item[] = [];
    if (editor && active) {
      const file = path.relative(active.root, editor.document.uri.fsPath).split(path.sep).join('/');
      const range = editor.document.getWordRangeAtPosition(editor.selection.active);
      const word = range && editor.document.getText(range);
      if (word) {
        const line = editor.selection.active.line + 1;
        items.push(
          { label: `Class diagram around ${word}`, make: () => classes(ws, `Class diagram: ${word}`, { name: word }) },
          {
            label: `Call graph of ${word}`,
            make: async () => {
              const hit = await resolveSymbolAt(ws.store, file, line, word);
              if (!hit) return { problem: `${word} is not in the index.` };
              const graph = await relationGraph(ws.store, hit.symbol, { depth: 2 });
              if (graph.nodes.length === 0) return { problem: `${word} has no known relations.` };
              return { title: `Relations: ${word}`, mermaid: callGraphMermaid(graph) };
            },
          }
        );
      }
      const dir = path.posix.dirname(file);
      items.push({ label: 'Class diagram of this file', description: file, make: () => classes(ws, `Classes in ${file}`, { path: file }) });
      if (dir !== '.') items.push({ label: 'Class diagram of this folder', description: dir, make: () => classes(ws, `Classes in ${dir}`, { path: dir }) });
    }
    items.push(
      { label: 'Class diagram of the workspace', description: ws.name, make: () => classes(ws, `Classes in ${ws.name}`, {}) },
      {
        label: 'Module map',
        description: ws.name,
        make: async () => ({ title: `Module map: ${ws.name}`, mermaid: moduleMapMermaid(await moduleMap(ws.store)) }),
      }
    );

    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Export which diagram as Mermaid?' });
    if (!pick) return;
    const made = await pick.make();
    if ('problem' in made) {
      void vscode.window.showInformationMessage(`PAiRS: ${made.problem}`);
      return;
    }
    const body = `\`\`\`mermaid\n${made.mermaid}\n\`\`\``;
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: `# ${made.title}\n\n${body}\n` });
    await vscode.window.showTextDocument(document, { preview: false });
    // Not awaited: the command is done once the document is open.
    void vscode.window.showInformationMessage('PAiRS: diagram exported.', 'Copy').then((choice) => (choice === 'Copy' ? vscode.env.clipboard.writeText(body) : undefined));
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(EXPORT_COMMAND, () =>
      run().catch((err: unknown) => void vscode.window.showErrorMessage(`PAiRS: export failed: ${(err as Error).message}`))
    )
  );
}
