// Runs inside VS Code while record-demo.mjs films the screen: writes code the
// way a coding assistant does (a burst of text, then save) with Live Changes
// open beside it. The edits are scripted; everything PAiRS shows is real.
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const signal = (name) => fs.writeFileSync(path.join(process.env.PAIRS_DEMO_DIR, name), '');
const run = (id, ...args) => vscode.commands.executeCommand(id, ...args);

async function type(rel, text) {
  const uri = vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, rel));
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

exports.run = async () => {
  await vscode.extensions.getExtension('ThalesoMilas.pairs').activate();
  const auth = vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, 'src/auth.ts'));
  await vscode.window.showTextDocument(auth, { viewColumn: vscode.ViewColumn.One, preview: false });
  for (const id of ['workbench.action.closeSidebar', 'workbench.action.closePanel', 'workbench.action.closeAuxiliaryBar']) await run(id);
  await sleep(8000); // first index
  await run('pairs.openLiveView');
  await sleep(3000);
  await run('notifications.clearAll');
  await sleep(1000);
  signal('start');
  await sleep(2500);
  await type('src/session.ts', SESSION);
  await sleep(7000);
  await type('src/auth.ts', AUTH);
  await sleep(26_000);
  signal('stop');
  await sleep(2000);
};
