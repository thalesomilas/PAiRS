/**
 * "Locations" tree in the PAiRS panel. Replaces VS Code's peek view for the
 * hover's "+N more" / "peek" links. The peek view had no way back: clicking a
 * location opened the file and closed the list. This tree stays put, so every
 * earlier location is one click away. Clicking an entry opens the file in a
 * preview tab and keeps the list in place.
 */

import * as vscode from 'vscode';

export const LOCATIONS_VIEW = 'pairs.locations';
export const SHOW_LOCATIONS_CMD = 'pairs.showLocations';

export interface LocationItem {
  /** Workspace-relative file, shown as the group heading. */
  file: string;
  /** Absolute path on disk. */
  abs: string;
  /** 1-indexed line. */
  line: number;
  /** Symbol name to show on the row. */
  name: string;
  fuzzy?: boolean;
}

type Node = { kind: 'file'; file: string; items: LocationItem[] } | { kind: 'loc'; item: LocationItem };

class LocationsProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private groups: Node[] = [];

  dispose(): void {
    this.changed.dispose();
  }

  set(items: LocationItem[]): void {
    const byFile = new Map<string, LocationItem[]>();
    for (const it of items) {
      const list = byFile.get(it.file) ?? [];
      list.push(it);
      byFile.set(it.file, list);
    }
    this.groups = [...byFile].map(([file, list]) => ({ kind: 'file', file, items: list }));
    this.changed.fire(undefined);
  }

  count(): number {
    return this.groups.reduce((n, g) => n + (g.kind === 'file' ? g.items.length : 0), 0);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'file') {
      const item = new vscode.TreeItem(node.file, vscode.TreeItemCollapsibleState.Expanded);
      item.description = `${node.items.length}`;
      item.iconPath = new vscode.ThemeIcon('file-code');
      item.tooltip = node.file;
      return item;
    }
    const { item: it } = node;
    const row = new vscode.TreeItem(it.name, vscode.TreeItemCollapsibleState.None);
    row.description = `line ${it.line}${it.fuzzy ? ' · fuzzy' : ''}`;
    row.iconPath = new vscode.ThemeIcon(it.fuzzy ? 'question' : 'symbol-method');
    row.tooltip = `${it.file}:${it.line}`;
    row.command = {
      command: 'vscode.open',
      title: 'Open',
      arguments: [
        vscode.Uri.file(it.abs),
        { preview: true, selection: new vscode.Range(Math.max(0, it.line - 1), 0, Math.max(0, it.line - 1), 0) },
      ],
    };
    return row;
  }

  getChildren(node?: Node): Node[] {
    if (!node) return this.groups;
    if (node.kind === 'file') return node.items.map((item) => ({ kind: 'loc', item }) as Node);
    return [];
  }
}

export interface LocationsView {
  /** Fills the tree and brings the PAiRS panel forward. */
  show(title: string, items: LocationItem[]): void;
}

export function registerLocationsView(context: vscode.ExtensionContext): LocationsView {
  const provider = new LocationsProvider();
  const view = vscode.window.createTreeView(LOCATIONS_VIEW, {
    treeDataProvider: provider,
    showCollapseAll: true,
  });
  view.message = 'Click a location to open it. Earlier entries stay here.';
  context.subscriptions.push(view, provider);

  context.subscriptions.push(
    vscode.commands.registerCommand(SHOW_LOCATIONS_CMD, (title: string, items: LocationItem[]) => {
      if (!Array.isArray(items)) return;
      view.title = title;
      provider.set(items);
      view.message = provider.count() === 0 ? 'No locations.' : undefined;
      void vscode.commands.executeCommand(`${LOCATIONS_VIEW}.focus`);
    })
  );

  return {
    show(title, items) {
      void vscode.commands.executeCommand(SHOW_LOCATIONS_CMD, title, items);
    },
  };
}
