// Runs in VS Code's extension host against a copy of ./fixture.
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const root = () => vscode.workspace.workspaceFolders[0].uri.fsPath;
const file = (rel) => path.join(root(), rel);
const recordings = () => file('.pairs/recordings');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, probe, timeout = 45_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

async function lensTitles(rel) {
  const uri = vscode.Uri.file(file(rel));
  await vscode.workspace.openTextDocument(uri);
  const lenses = (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri, 100)) ?? [];
  return lenses.map((l) => l.command?.title);
}

function recordedScenes() {
  if (!fs.existsSync(recordings())) return [];
  return fs
    .readdirSync(recordings())
    .flatMap((name) => fs.readFileSync(path.join(recordings(), name), 'utf8').split('\n').slice(1))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

suite('PAiRS in VS Code', () => {
  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('ThalesoMilas.pairs');
    assert.ok(extension, 'extension under test is not loaded');
    await extension.activate();
    await until('the first index', async () => (await lensTitles('src/auth.ts')).includes('1 caller'));
  });

  test('registers the Live Changes, caller count and diagram commands', async () => {
    const commands = await vscode.commands.getCommands(true);
    for (const id of ['openLiveView', 'enableLiveView', 'disableLiveView', 'startRecording', 'stopRecording', 'replayRecording', 'saveRecentChanges', 'deleteRecordings', 'exportDiagram', 'clearActivity', 'markReviewed']) {
      assert.ok(commands.includes(`pairs.${id}`), `pairs.${id} is missing`);
    }
  });

  test('has Live Changes and recording switched off by default', () => {
    assert.strictEqual(vscode.workspace.getConfiguration('pairs.liveView').inspect('enabled').defaultValue, false);
    assert.strictEqual(vscode.workspace.getConfiguration('pairs.liveView').get('record'), false);
  });

  test('shows caller counts above declarations', async () => {
    assert.deepStrictEqual(await lensTitles('src/auth.ts'), ['1 caller']);
  });

  test('opens the Live Changes panel', async () => {
    await vscode.commands.executeCommand('pairs.openLiveView');
    await until('the panel tab', () => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'PAiRS Live Changes')), 10_000);
  });

  test('writes nothing while recording is off', async () => {
    fs.appendFileSync(file('src/auth.ts'), '\nexport function logout(): void {}\n');
    // Long enough for the watcher, the re-index and the quiet period.
    await sleep(8000);
    assert.strictEqual(fs.existsSync(recordings()), false);
  });

  test('saves the recent changes on request', async () => {
    await vscode.commands.executeCommand('pairs.saveRecentChanges');
    const scenes = await until('the saved recording', () => (recordedScenes().length ? recordedScenes() : null), 10_000);
    assert.ok(scenes.some((s) => s.nodes.some((n) => n.name === 'logout' && n.state === 'added')));
  });

  test('records a change as it is saved, once recording is on', async () => {
    await vscode.commands.executeCommand('pairs.startRecording');
    try {
      fs.writeFileSync(
        file('src/session.ts'),
        "import { BaseStore } from './store';\n\n/** Holds active sessions. */\nexport class SessionStore extends BaseStore {}\n"
      );
      const scene = await until('the recorded scene', () => recordedScenes().find((s) => s.nodes.some((n) => n.name === 'SessionStore')));
      assert.strictEqual(scene.nodes.find((n) => n.name === 'SessionStore').state, 'added');
      assert.ok(scene.links.some((l) => l.kind === 'EXTENDS' && l.state === 'added'));
      assert.ok(!JSON.stringify(scene).includes('return password'), 'a recording must not hold function bodies');
    } finally {
      await vscode.commands.executeCommand('pairs.stopRecording');
    }
  });

  test('follows a git worktree added while the window is open', async () => {
    const other = `${root()}-agent`;
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args) => execFileSync('git', ['-C', root(), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { env });
    git('init', '-q', '-b', 'main');
    git('add', 'src');
    git('commit', '-qm', 'first');
    await vscode.commands.executeCommand('pairs.openLiveView');
    await vscode.commands.executeCommand('pairs.startRecording');
    try {
      git('worktree', 'add', '-q', '-b', 'agent', other);
      const index = file(`.pairs/worktrees/${path.basename(other)}/index.db`);
      await until('the worktree index', () => fs.existsSync(index));
      // The initial index and watcher of the new worktree.
      await sleep(5000);
      fs.appendFileSync(path.join(other, 'src/auth.ts'), '\nexport function fromAgent(): void {}\n');
      const scene = await until('the worktree scene', () => recordedScenes().find((s) => s.nodes.some((n) => n.name === 'fromAgent')));
      assert.strictEqual(scene.source, path.basename(other));
      assert.strictEqual(fs.existsSync(path.join(other, '.pairs')), false, 'nothing may be written into the worktree');
      await vscode.commands.executeCommand('pairs.markReviewed');
    } finally {
      await vscode.commands.executeCommand('pairs.stopRecording');
      if (fs.existsSync(other)) git('worktree', 'remove', '--force', other);
    }
  });

  test('exports a class diagram as Mermaid', async () => {
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(file('src/store.ts')), { viewColumn: vscode.ViewColumn.One });
    const at = new vscode.Position(1, 15);
    editor.selection = new vscode.Selection(at, at);
    const done = vscode.commands.executeCommand('pairs.exportDiagram');
    await sleep(1000);
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await done;
    const document = await until(
      'the diagram document',
      () => vscode.workspace.textDocuments.find((d) => d.isUntitled && d.getText().includes('```mermaid')),
      10_000
    );
    assert.match(document.getText(), /classDiagram[\s\S]*BaseStore/);
  });
});
