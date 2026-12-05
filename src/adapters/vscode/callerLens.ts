/** "3 callers · 2 subtypes" above declarations (`pairs.codeLens.enabled`). Click to peek the places. */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { callerCounts, usesTitle, type UseSite } from '../../core/analyze/callerCounts';
import { langForPath } from '../../core/indexer/parserRegistry';
import type { HoverWorkspace } from './hover';

const PEEK_COMMAND = 'pairs.peekUses';
const MAX_SITES = 200;

/** Returns a function to call when the index changed. */
export function registerCallerLens(context: vscode.ExtensionContext, workspaces: readonly HoverWorkspace[]): () => void {
  const changed = new vscode.EventEmitter<void>();
  const enabled = (uri: vscode.Uri): boolean => vscode.workspace.getConfiguration('pairs.codeLens', uri).get<boolean>('enabled', true);
  const provider: vscode.CodeLensProvider = {
    onDidChangeCodeLenses: changed.event,
    async provideCodeLenses(document) {
      if (document.uri.scheme !== 'file' || !enabled(document.uri) || !langForPath(document.uri.fsPath)) return [];
      const folder = vscode.workspace.getWorkspaceFolder(document.uri);
      const ws = folder && workspaces.find((w) => w.name === folder.name);
      if (!ws) return [];
      const file = path.relative(ws.root, document.uri.fsPath).split(path.sep).join('/');
      const uses = await callerCounts(ws.store, file);
      return uses
        .filter((u) => u.line <= document.lineCount)
        .map((u) => {
          const line = Math.max(0, u.line - 1);
          const column = Math.max(0, document.lineAt(line).text.indexOf(u.name));
          const position = new vscode.Position(line, column);
          return new vscode.CodeLens(new vscode.Range(position, position), {
            title: usesTitle(u),
            command: PEEK_COMMAND,
            arguments: [document.uri, position, ws.root, u.sites.slice(0, MAX_SITES)],
          });
        });
    },
  };
  context.subscriptions.push(
    changed,
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, provider),
    vscode.commands.registerCommand(PEEK_COMMAND, (uri: vscode.Uri, position: vscode.Position, root: string, sites: UseSite[]) => {
      const locations = sites.map((s) => new vscode.Location(vscode.Uri.file(path.join(root, s.file)), new vscode.Position(Math.max(0, s.line - 1), 0)));
      return vscode.commands.executeCommand('editor.action.showReferences', uri, position, locations);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('pairs.codeLens')) changed.fire();
    })
  );
  return () => changed.fire();
}
