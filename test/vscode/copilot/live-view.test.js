// Live Changes while a coding assistant edits the workspace. No assistant is
// driven here: the edits below imitate one (a burst of typed text, then a save)
// and go through the editor like typed code. PAiRS itself is real: its index,
// its watcher and its Live Changes panel are what the assertions check.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const root = () => vscode.workspace.workspaceFolders[0].uri.fsPath;
const file = (rel) => path.join(root(), rel);
const recordings = () => file('.pairs/recordings');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (id, ...args) => vscode.commands.executeCommand(id, ...args);

async function until(what, probe, timeout = 45_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

function recordedScenes() {
  if (!fs.existsSync(recordings())) return [];
  return fs
    .readdirSync(recordings())
    .flatMap((name) => fs.readFileSync(path.join(recordings(), name), 'utf8').split('\n').slice(1))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

// Types like an assistant: short bursts, so the editor and the watcher see it grow.
async function assistantWrites(rel, text) {
  const uri = vscode.Uri.file(file(rel));
  if (!fs.existsSync(uri.fsPath)) fs.writeFileSync(uri.fsPath, '');
  const editor = await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One, preview: false });
  const all = new vscode.Range(0, 0, editor.document.lineCount, 0);
  await editor.edit((e) => e.delete(editor.document.validateRange(all)));
  for (let i = 0; i < text.length; i += 4) {
    const end = editor.document.positionAt(editor.document.getText().length);
    await editor.edit((e) => e.insert(end, text.slice(i, i + 4)), { undoStopBefore: false, undoStopAfter: false });
    editor.revealRange(new vscode.Range(end, end));
    await sleep(22);
  }
  await editor.document.save();
}

const SESSION = `import { BaseStore } from './store';

/** Keeps the sessions of signed-in users. */
export class SessionStore extends BaseStore {
  open(user: string): string {
    this.save();
    return user;
  }
}
`;

const AUTH = `import { SessionStore } from './session';

export function verifyHash(password: string): boolean {
  return password.startsWith('$');
}

export function login(user: string, password: string): string {
  if (!verifyHash(password)) return '';
  return new SessionStore().open(user);
}
`;

suite('Live Changes while a coding assistant edits (simulated)', () => {
  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('ThalesoMilas.pairs');
    assert.ok(extension, 'extension under test is not loaded');
    await extension.activate();
    await until('the first index', async () => {
      await vscode.workspace.openTextDocument(vscode.Uri.file(file('src/auth.ts')));
      const lenses = (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', vscode.Uri.file(file('src/auth.ts')), 100)) ?? [];
      return lenses.some((l) => l.command?.title === '1 caller');
    });
  });

  test('opens Live Changes beside the editor from a clean baseline', async () => {
    for (const id of ['workbench.action.closeSidebar', 'workbench.action.closePanel', 'workbench.action.closeAuxiliaryBar']) await run(id);
    await run('notifications.clearAll');
    await vscode.window.showTextDocument(vscode.Uri.file(file('src/auth.ts')), { viewColumn: vscode.ViewColumn.One, preview: false });
    await run('pairs.openLiveView');
    await until('the panel tab', () => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'PAiRS Live Changes')), 10_000);
    await run('pairs.markReviewed');
    await sleep(2000);
  });

  test('the assistant adds a class in a new file; PAiRS reports it as added', async () => {
    await assistantWrites('src/session.ts', SESSION);
    await sleep(7000); // the save, the watcher and the re-index
    await run('pairs.saveRecentChanges');
    const scene = await until('the scene for SessionStore', () => recordedScenes().find((s) => s.nodes.some((n) => n.name === 'SessionStore')));
    assert.strictEqual(scene.nodes.find((n) => n.name === 'SessionStore').state, 'added');
    assert.ok(scene.links.some((l) => l.kind === 'EXTENDS' && l.state === 'added'), 'SessionStore extends BaseStore must be reported');
  });

  test('the assistant changes login; PAiRS flags it with its unchanged caller', async () => {
    await assistantWrites('src/auth.ts', AUTH);
    await sleep(7000);
    await run('pairs.saveRecentChanges');
    const scene = await until('the scene for login', () =>
      recordedScenes().find((s) => s.nodes.some((n) => n.name === 'login' && n.state === 'changed'))
    );
    const states = Object.fromEntries(scene.nodes.filter((n) => n.state !== 'context').map((n) => [n.name, n.state]));
    assert.strictEqual(states.verifyHash, 'added');
    assert.strictEqual(states.checkPassword, 'removed');
    assert.ok(!JSON.stringify(scene).includes("startsWith('$')"), 'a recording must not hold function bodies');
  });

  test('keeps Live Changes open with the result on screen', async () => {
    await sleep(6000);
    assert.ok(vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'PAiRS Live Changes')));
  });
});
