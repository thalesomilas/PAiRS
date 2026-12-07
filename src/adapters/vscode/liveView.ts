/**
 * "Live Changes": watches what saves do to the code graph and tells it, as an
 * animated panel and as a list in the PAiRS panel. The panel opens on the net
 * result ranked by consequence, over the open folders and the repository's
 * other git worktrees. Recent scenes stay in memory for replay; writing them to `.pairs/recordings/` is opt-in
 * (`pairs.liveView.record`, off by default). Nothing here calls a model.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AgentDetector, DEFAULT_IDLE_MS, sessionLabel, type Activity } from '../../core/live/agentActivity';
import { ChangeTracker, type Scene, type Since } from '../../core/live/capture';
import { liveChannel, type LiveChannel } from '../../core/live/channel';
import { playerHtml, readLayout } from '../../core/live/playerHtml';
import { RECORDING_EXT, headerLine, parseRecording, planRetention, recordingName, sceneLine } from '../../core/live/recording';
import { buildReview, type Review } from '../../core/live/review';
import { itemScene } from '../../core/live/rank';
import { playScene } from '../../core/live/stage';
import { monitorWorktrees, sourceReader, type WatchedTree, type WorktreeMonitor } from '../../core/live/worktrees';
import { listWorktrees, samePath } from '../../platform/gitWorktrees';
import type { CodeStore } from '../../store/graph/codeStore';
import { registerActivityView } from './activityView';
import { registerAgentSignals } from './agentSignals';

export interface LiveWorkspace {
  root: string;
  name: string;
  pairsDir: string;
  store: CodeStore;
}

export type { LiveChannel };

export const LIVE_COMMANDS = [
  'pairs.openLiveView',
  'pairs.enableLiveView',
  'pairs.disableLiveView',
  'pairs.startRecording',
  'pairs.stopRecording',
  'pairs.replayRecording',
  'pairs.saveRecentChanges',
  'pairs.deleteRecordings',
  'pairs.markReviewed',
] as const;

const PRIVACY_NOTE = 'PAiRS is recording changes. Recordings in .pairs/recordings hold file paths, names, signatures and first comment sentences, but no function bodies.';

interface Entry {
  ws: LiveWorkspace;
  scene: Scene;
}

/** Something the panel can show: an open folder or another git worktree. */
interface Source {
  ws: LiveWorkspace;
  label: string;
  tracker: ChangeTracker;
}

type Mode = Since | 'saves';
const ALL = 'all';
const LAYOUT_KEY = 'pairs.liveView.layout';

export function registerLiveView(
  context: vscode.ExtensionContext,
  workspaces: readonly LiveWorkspace[],
  warn: (m: string) => void
): (ws: LiveWorkspace) => LiveChannel {
  const cfg = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('pairs.liveView');
  const enabled = (): boolean => cfg().get<boolean>('enabled', false);
  const recent: Entry[] = [];
  const channels: LiveChannel[] = [];
  /** Open recording file per workspace root. */
  const sessions = new Map<string, string>();
  let recording = cfg().get<boolean>('record', false) === true;
  let panel: vscode.WebviewPanel | undefined;
  let replay: { ws: LiveWorkspace; scenes: Scene[]; label: string } | undefined;
  let waiting = 0;
  const folders: { ws: LiveWorkspace; tracker: ChangeTracker }[] = [];
  let monitor: WorktreeMonitor | undefined;
  let chosen = ALL;
  let mode: Mode = 'reviewed';
  let scope = '';
  let review: Review | undefined;
  let refreshing = false;
  let stale = false;
  const idleMs = (): number => Math.max(5, cfg().get<number>('agentIdleSeconds', DEFAULT_IDLE_MS / 1000)) * 1000;
  const detector = new AgentDetector({ idleMs: idleMs() });
  /** The agent session in view: started when an agent is detected, closed when it goes quiet. */
  let session: { source: string; files: number; ended: boolean; reason: string } | undefined;

  const dirOf = (ws: LiveWorkspace): string => path.join(ws.pairsDir, 'recordings');
  const bufferSize = (): number => Math.max(0, cfg().get<number>('bufferScenes', 100));
  const post = (m: unknown): void => void panel?.webview.postMessage(m);
  const announce = (): void => {
    if (!session) return post({ type: 'session', text: '' });
    post({ type: 'session', text: sessionLabel(session), ended: session.ended, reason: session.reason });
  };
  const status = (): void => post({ type: 'status', recording, waiting: replay ? waiting : 0 });

  function folderLabel(ws: LiveWorkspace): string {
    const here = listWorktrees(ws.root).find((w) => samePath(w.root, ws.root));
    if (!here) return ws.name;
    const name = workspaces.length > 1 || !here.main ? ws.name : 'main checkout';
    return `${name} (${here.branch})`;
  }

  const treeWorkspace = (t: WatchedTree): LiveWorkspace => ({ root: t.root, name: t.name, pairsDir: workspaces[t.owner]!.pairsDir, store: t.store });

  function sources(): Source[] {
    return [
      ...folders.map((f) => ({ ws: f.ws, label: folderLabel(f.ws), tracker: f.tracker })),
      ...(monitor?.trees() ?? [])
        .filter((t) => t.ready)
        .map((t) => ({ ws: treeWorkspace(t), label: `${t.main ? 'main checkout' : t.name} (${t.branch})`, tracker: t.tracker })),
    ];
  }

  const selected = (): Source[] => sources().filter((s) => chosen === ALL || s.ws.root === chosen);
  const shows = (e: Entry): boolean => chosen === ALL || e.ws.root === chosen;

  function controls(): void {
    const all = sources();
    if (chosen !== ALL && !all.some((s) => s.ws.root === chosen)) chosen = ALL;
    const pending = monitor?.trees().filter((t) => !t.ready).map((t) => t.name) ?? [];
    const skipped = monitor?.skipped() ?? [];
    const note = [
      pending.length ? `Indexing worktree ${pending.join(', ')}…` : '',
      skipped.length ? `Not watching ${skipped.join(', ')}: limit of ${cfg().get<number>('maxWorktrees', 4)} worktrees (pairs.liveView.maxWorktrees).` : '',
    ]
      .filter(Boolean)
      .join(' ');
    post({
      type: 'controls',
      sources: [{ id: ALL, label: 'All sources' }, ...all.map((s) => ({ id: s.ws.root, label: s.label }))],
      source: chosen,
      since: mode,
      replay: replay !== undefined,
      note,
      speed: cfg().get<number>('speed', 1),
    });
  }

  /** Work out the net view again; calls that arrive meanwhile are folded into one more round. */
  async function refresh(): Promise<void> {
    stale = true;
    if (refreshing) return;
    refreshing = true;
    try {
      while (stale) {
        stale = false;
        if (!panel || replay || mode === 'saves') break;
        const since = mode;
        const found = await Promise.all(selected().map(async (s) => ({ id: s.ws.root, label: s.label, net: await s.tracker.net(since) })));
        if (since !== mode || replay) {
          stale = true;
          continue;
        }
        review = buildReview(found, since, scope);
        if (session) session.files = review.view.files;
        post({ type: 'review', view: review.view });
        announce();
      }
    } catch (err) {
      warn(`live view: ${(err as Error).message}`);
    } finally {
      refreshing = false;
    }
  }

  const reset = (): void => {
    controls();
    if (replay || mode === 'saves') {
      const scenes = replay ? replay.scenes : recent.filter(shows).map((e) => e.scene);
      post({ type: 'reset', mode: replay ? 'replay' : 'live', label: replay?.label ?? '', speed: cfg().get<number>('speed', 1), scenes: scenes.map(playScene) });
    } else {
      void refresh();
    }
    status();
    announce();
  };

  /** An agent started editing: take its session as the view, and show the panel if asked. Quiet for a person typing. */
  function agentStarted(a: Activity): void {
    if (!enabled()) return;
    session = { source: a.source, files: session && !session.ended ? session.files : 0, ended: false, reason: a.reason };
    mode = 'session';
    replay = undefined;
    if (panel || cfg().get<boolean>('agentReveal', true)) {
      openPanel();
      reset();
    }
  }

  /** The agent has been quiet for the set time: the session stays on screen as a summary to review. */
  function agentStopped(): void {
    if (!session || session.ended) return;
    session.ended = true;
    for (const s of sources()) s.tracker.endSession();
    announce();
    void refresh();
  }

  detector.onChange((a) => {
    if (a.state === 'agent') agentStarted(a);
    else agentStopped();
  });
  registerAgentSignals(
    context,
    workspaces.map((w) => w.root),
    detector,
    enabled
  );

  function startWorktrees(): void {
    if (monitor || !enabled() || !cfg().get<boolean>('worktrees', true) || !vscode.workspace.isTrusted) return;
    monitor = monitorWorktrees({
      folders: workspaces,
      grammarsDir: path.join(context.extensionPath, 'dist', 'grammars'),
      queriesDir: path.join(context.extensionPath, 'dist', 'queries'),
      limit: () => cfg().get<number>('maxWorktrees', 4),
      scene: (tree, scene) => {
        scene.source = tree.name;
        publish(treeWorkspace(tree), scene);
      },
      changed: () => {
        controls();
        void refresh();
      },
      warn,
    });
  }

  async function stopWorktrees(): Promise<void> {
    const old = monitor;
    monitor = undefined;
    await old?.dispose();
  }

  async function markReviewed(): Promise<void> {
    // Everything is marked, also what a scope had hidden: show it all again.
    scope = '';
    await Promise.all(selected().map((s) => s.tracker.markReviewed()));
    if (session?.ended) {
      session = undefined;
      announce();
    }
    await refresh();
  }

  function files(ws: LiveWorkspace): { name: string; size: number }[] {
    try {
      return fs
        .readdirSync(dirOf(ws))
        .filter((n) => n.endsWith(RECORDING_EXT))
        .map((name) => ({ name, size: fs.statSync(path.join(dirOf(ws), name)).size }));
    } catch {
      return [];
    }
  }

  /** Append scenes to `file`, or to a new recording; returns the file written. */
  function write(ws: LiveWorkspace, scenes: readonly Scene[], file: string | undefined): string {
    const dir = dirOf(ws);
    fs.mkdirSync(dir, { recursive: true });
    if (!file) {
      const start = scenes[0]!.at;
      const name = recordingName(start);
      file = path.join(dir, name);
      for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, name.replace(RECORDING_EXT, `-${i}${RECORDING_EXT}`));
      fs.writeFileSync(file, headerLine(start));
    }
    fs.appendFileSync(file, scenes.map(sceneLine).join(''));
    const max = Math.max(1, cfg().get<number>('maxRecordingMB', 50)) * 1024 * 1024;
    for (const old of planRetention(files(ws), max, path.basename(file))) fs.rmSync(path.join(dir, old), { force: true });
    return file;
  }

  const light = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
  light.text = '$(record) PAiRS recording';
  light.tooltip = 'Click to stop recording code changes';
  light.command = 'pairs.stopRecording';
  const indicator = (): void => (recording ? light.show() : light.hide());
  indicator();

  function setRecording(on: boolean): void {
    if (on === recording) return;
    recording = on;
    sessions.clear();
    status();
    indicator();
    if (!on) return;
    void vscode.window.showInformationMessage(enabled() ? PRIVACY_NOTE : 'PAiRS: nothing will be recorded while pairs.liveView.enabled is off.');
  }

  /** Open a node's declaration, looked up in the current index: a recorded line number may be stale. */
  async function open(ws: LiveWorkspace, scene: Scene, key: string): Promise<void> {
    const n = scene.nodes.find((x) => x.key === key);
    if (!n) return;
    const rows =
      n.kind === 'module'
        ? await ws.store.query(`SELECT startLine FROM Symbol WHERE file = ? AND kind = 'module'`, { file: n.file })
        : await ws.store.query(`SELECT startLine FROM Symbol WHERE file = ? AND qualified = ? AND kind = ? ORDER BY startLine`, {
            file: n.file,
            qualified: n.qualified,
            kind: n.kind,
          });
    const abs = path.resolve(ws.root, n.file);
    const rel = path.relative(ws.root, abs);
    if (rows.length === 0 || rel.startsWith('..') || path.isAbsolute(rel)) {
      void vscode.window.showInformationMessage(`PAiRS: ${n.name} no longer exists in ${n.file}.`);
      return;
    }
    const line = Math.max(0, Number(rows[0]!.startLine) - 1);
    await vscode.window.showTextDocument(vscode.Uri.file(abs), { selection: new vscode.Range(line, 0, line, 0), preview: true, viewColumn: vscode.ViewColumn.One });
  }

  const tryOpen = (ws: LiveWorkspace, scene: Scene, key: string): void =>
    void open(ws, scene, key).catch((err: unknown) => warn(`open failed: ${(err as Error).message}`));

  const setEnabled = (on: boolean): Thenable<void> => cfg().update('enabled', on, vscode.ConfigurationTarget.Global);

  /** Turning the feature off drops what it holds: the panel, worktree watchers, the agent session and recent changes. */
  function switchedOff(): void {
    void stopWorktrees();
    panel?.dispose();
    session = undefined;
    replay = undefined;
    recent.length = 0;
  }

  function openPanel(): void {
    // Asking for the panel is asking for the feature: it was off by default, so turn it on.
    if (!enabled()) void setEnabled(true);
    startWorktrees();
    if (panel) {
      panel.reveal(undefined, true);
      return;
    }
    panel = vscode.window.createWebviewPanel(
      'pairsLive',
      'PAiRS Live Changes',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true }
    );
    panel.onDidDispose(() => {
      panel = undefined;
      replay = undefined;
      waiting = 0;
    });
    panel.webview.onDidReceiveMessage((m: { type?: string; scene?: string; key?: string; id?: string; value?: string; layout?: unknown }) => {
      if (m.type === 'ready') reset();
      else if (m.type === 'layout') void context.globalState.update(LAYOUT_KEY, readLayout(m.layout));
      else if (m.type === 'scope' && typeof m.value === 'string') {
        scope = m.value;
        void refresh();
      }
      else if (m.type === 'source' && m.id) {
        chosen = m.id;
        reset();
      } else if (m.type === 'since' && (m.value === 'reviewed' || m.value === 'session' || m.value === 'saves')) {
        mode = m.value;
        reset();
      } else if (m.type === 'reviewed') void markReviewed().catch((err: unknown) => warn(`mark reviewed failed: ${(err as Error).message}`));
      else if (m.type === 'show' && m.id) {
        const play = review?.play(m.id);
        if (play) post({ type: 'show', scene: play });
      }
      else if (m.type === 'record') setRecording(!recording);
      else if (m.type === 'replay') void vscode.commands.executeCommand('pairs.replayRecording');
      else if (m.type === 'live') {
        replay = undefined;
        waiting = 0;
        reset();
      } else if (m.type === 'open' && m.key) {
        if (replay) {
          const scene = replay.scenes.find((s) => s.id === m.scene);
          const tree = monitor?.trees().find((t) => t.name === scene?.source);
          if (scene) tryOpen(tree ? treeWorkspace(tree) : replay.ws, scene, m.key);
        } else if (mode !== 'saves') {
          const found = m.scene ? review?.find(m.scene) : undefined;
          const source = found && sources().find((s) => s.ws.root === found.source);
          if (found && source) tryOpen(source.ws, found.scene ?? itemScene(found.net, found.item).scene, m.key);
        } else {
          const hit = recent.find((e) => e.scene.id === m.scene);
          if (hit) tryOpen(hit.ws, hit.scene, m.key);
        }
      }
    });
    panel.webview.html = playerHtml(crypto.randomBytes(16).toString('base64'), panel.webview.cspSource, readLayout(context.globalState.get(LAYOUT_KEY)));
  }

  const activity = registerActivityView(context, (root, scene, key) => {
    const ws = sources().find((s) => s.ws.root === root)?.ws;
    if (ws) tryOpen(ws, scene, key);
    else void vscode.window.showInformationMessage('PAiRS: that worktree is no longer watched.');
  });

  function publish(ws: LiveWorkspace, scene: Scene): void {
    // Scene ids are per tracker; make them unique across folders.
    scene.id = `${ws.name}-${scene.id}`;
    const max = bufferSize();
    recent.push({ ws, scene });
    recent.splice(0, Math.max(0, recent.length - max));
    activity.record(ws.root, scene);
    if (replay) {
      waiting++;
      status();
    } else if (mode === 'saves' && chosen !== ALL && chosen !== ws.root) {
      // Another source is being watched.
    } else if (mode === 'saves') {
      post({ type: 'add', scene: playScene(scene), max: Math.max(1, max) });
    }
    if (!recording) return;
    try {
      sessions.set(ws.root, write(ws, [scene], sessions.get(ws.root)));
    } catch (err) {
      warn(`recording failed and was stopped: ${(err as Error).message}`);
      setRecording(false);
    }
  }

  async function pickRecording(): Promise<void> {
    const items = workspaces
      .flatMap((ws) =>
        files(ws).map((f) => ({
          label: f.name.replace(RECORDING_EXT, ''),
          description: `${ws.name} · ${Math.ceil(f.size / 1024)} KB`,
          ws,
          file: path.join(dirOf(ws), f.name),
        }))
      )
      .sort((a, b) => b.label.localeCompare(a.label));
    if (items.length === 0) {
      void vscode.window.showInformationMessage('PAiRS: there are no recordings yet.');
      return;
    }
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Replay which recording?' });
    if (!pick) return;
    const parsed = parseRecording(fs.readFileSync(pick.file, 'utf8'));
    if ('error' in parsed) {
      void vscode.window.showWarningMessage(`PAiRS: ${parsed.error}`);
      return;
    }
    if (parsed.skipped) warn(`${parsed.skipped} unreadable lines skipped in ${pick.label}`);
    replay = { ws: pick.ws, scenes: parsed.scenes, label: new Date(parsed.header.startedAt).toLocaleString() };
    waiting = 0;
    if (panel) {
      panel.reveal(undefined, true);
      reset();
    } else {
      openPanel();
    }
  }

  function saveRecent(): void {
    if (recent.length === 0) {
      void vscode.window.showInformationMessage('PAiRS: there are no recent changes to save.');
      return;
    }
    const byRoot = new Map<string, Entry[]>();
    for (const e of recent) byRoot.set(e.ws.root, [...(byRoot.get(e.ws.root) ?? []), e]);
    for (const entries of byRoot.values()) {
      const scenes = entries.map((e) => e.scene);
      const file = write(entries[0]!.ws, scenes, undefined);
      void vscode.window.showInformationMessage(`PAiRS: saved ${scenes.length} changes to ${vscode.workspace.asRelativePath(file)}.`);
    }
  }

  async function deleteRecordings(): Promise<void> {
    const count = workspaces.reduce((n, ws) => n + files(ws).length, 0);
    if (count === 0) {
      void vscode.window.showInformationMessage('PAiRS: there are no recordings to delete.');
      return;
    }
    const choice = await vscode.window.showWarningMessage(`Delete ${count} PAiRS recording(s)? This cannot be undone.`, { modal: true }, 'Delete');
    if (choice !== 'Delete') return;
    for (const ws of workspaces) for (const f of files(ws)) fs.rmSync(path.join(dirOf(ws), f.name), { force: true });
    sessions.clear();
  }

  context.subscriptions.push(
    light,
    { dispose: () => panel?.dispose() },
    vscode.commands.registerCommand('pairs.openLiveView', openPanel),
    vscode.commands.registerCommand('pairs.enableLiveView', async () => {
      await setEnabled(true);
      void vscode.window.showInformationMessage('PAiRS: Live Changes is on. It tracks what saved files change in the structure of the code.');
    }),
    vscode.commands.registerCommand('pairs.disableLiveView', () => setEnabled(false)),
    vscode.commands.registerCommand('pairs.startRecording', () => setRecording(true)),
    vscode.commands.registerCommand('pairs.stopRecording', () => setRecording(false)),
    vscode.commands.registerCommand('pairs.replayRecording', () => pickRecording()),
    vscode.commands.registerCommand('pairs.saveRecentChanges', saveRecent),
    vscode.commands.registerCommand('pairs.deleteRecordings', () => deleteRecordings()),
    vscode.commands.registerCommand('pairs.markReviewed', markReviewed),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (panel) startWorktrees();
    }),
    { dispose: () => void stopWorktrees() },
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('pairs.liveView.enabled')) {
        if (enabled()) {
          for (const c of channels) c.seed();
          if (panel) startWorktrees();
        } else switchedOff();
      }
      if (e.affectsConfiguration('pairs.liveView.worktrees')) {
        if (!cfg().get<boolean>('worktrees', true)) void stopWorktrees().then(reset);
        else if (panel) startWorktrees();
      }
      if (e.affectsConfiguration('pairs.liveView.agentIdleSeconds')) detector.setIdleMs(idleMs());
      if (e.affectsConfiguration('pairs.liveView.maxWorktrees')) void monitor?.poll();
      if (e.affectsConfiguration('pairs.liveView.record')) setRecording(cfg().get<boolean>('record', false) === true);
    })
  );
  if (recording) void vscode.window.showInformationMessage(PRIVACY_NOTE);

  return (ws) => {
    const tracker = new ChangeTracker(ws.store, sourceReader(ws.root));
    folders.push({ ws, tracker });
    const channel = liveChannel(tracker, {
      scene: (scene) => publish(ws, scene),
      settled: () => void refresh(),
      error: (err) => warn(`live view: ${(err as Error).message}`),
      enabled,
    });
    channels.push(channel);
    return channel;
  };
}
