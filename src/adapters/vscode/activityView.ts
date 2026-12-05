/**
 * The list form of "Live Changes" in the PAiRS panel: one entry per burst of
 * saves, each told in plain sentences. Clicking a sentence opens the code.
 */

import * as vscode from 'vscode';
import type { Scene } from '../../core/live/capture';
import { headline, narrate, type Beat, type Tone } from '../../core/live/narrate';

interface SceneEntry {
  type: 'scene';
  root: string;
  scene: Scene;
}

interface SentenceEntry {
  type: 'sentence';
  parent: SceneEntry;
  beat: Beat;
}

type Entry = SceneEntry | SentenceEntry;

const MAX_SCENES = 100;
const OPEN_COMMAND = 'pairs.openChange';

export interface ActivityFeed {
  record(root: string, scene: Scene): void;
}

const ICONS: Record<Tone, [string, string?]> = {
  info: ['info'],
  added: ['diff-added', 'gitDecoration.addedResourceForeground'],
  changed: ['diff-modified', 'gitDecoration.modifiedResourceForeground'],
  removed: ['diff-removed', 'gitDecoration.deletedResourceForeground'],
  warn: ['warning', 'list.warningForeground'],
};

export function registerActivityView(context: vscode.ExtensionContext, open: (root: string, scene: Scene, key: string) => void): ActivityFeed {
  const entries: SceneEntry[] = [];
  const changed = new vscode.EventEmitter<void>();
  const provider: vscode.TreeDataProvider<Entry> = {
    onDidChangeTreeData: changed.event,
    getChildren: (e) => {
      if (!e) return entries;
      if (e.type !== 'scene') return [];
      // The first sentence is the headline, already shown on the parent.
      return narrate(e.scene)
        .slice(1)
        .map((beat) => ({ type: 'sentence', parent: e, beat }));
    },
    getTreeItem: (e) => {
      if (e.type === 'scene') {
        const item = new vscode.TreeItem(
          e.scene.source ? `${e.scene.source} · ${headline(e.scene)}` : headline(e.scene),
          e === entries[0] ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
        );
        item.id = `${e.root}/${e.scene.id}`;
        item.description = new Date(e.scene.at).toLocaleTimeString();
        item.tooltip = e.scene.files.map((f) => f.path).join('\n');
        item.iconPath = new vscode.ThemeIcon('history');
        return item;
      }
      const { beat, parent } = e;
      const item = new vscode.TreeItem(beat.text);
      const [icon, color] = ICONS[beat.tone];
      item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
      item.tooltip = beat.quote ? `${beat.text}\n\n“${beat.quote}” — from its comment` : beat.text;
      if (beat.focus[0]) item.command = { command: OPEN_COMMAND, title: 'Open', arguments: [parent.root, parent.scene, beat.focus[0]] };
      return item;
    },
  };
  context.subscriptions.push(
    changed,
    vscode.window.createTreeView('pairs.activity', { treeDataProvider: provider }),
    vscode.commands.registerCommand(OPEN_COMMAND, open),
    vscode.commands.registerCommand('pairs.clearActivity', () => {
      entries.length = 0;
      changed.fire();
    })
  );
  return {
    record(root, scene) {
      entries.unshift({ type: 'scene', root, scene });
      entries.length = Math.min(entries.length, MAX_SCENES);
      changed.fire();
    },
  };
}
