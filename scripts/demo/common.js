// Shared by the demo drivers: they run inside VS Code while record-demo.mjs
// films the screen. Edits and clicks are scripted; everything PAiRS shows is real.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const vscode = require('vscode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = () => vscode.workspace.workspaceFolders[0].uri.fsPath;
const signal = (name) => fs.writeFileSync(path.join(process.env.PAIRS_DEMO_DIR, name), '');
const run = (id, ...args) => vscode.commands.executeCommand(id, ...args);
/** A real mouse click / key press on the filmed display (webviews take no API input). */
const x = (...args) => execFileSync('python3', [path.join(__dirname, 'xinput.py'), ...args.map(String)]);
/** Tells PAiRS an agent is at work, as its Claude Code hook does. */
const agentTick = () => {
  fs.mkdirSync(path.join(root(), '.pairs'), { recursive: true });
  fs.writeFileSync(path.join(root(), '.pairs', 'agent-activity'), String(Date.now()));
};

/** Replaces a file's text the way an assistant streams it: bursts of text, then save. */
async function type(rel, text, { from = 0 } = {}) {
  const uri = vscode.Uri.file(path.join(root(), rel));
  if (!fs.existsSync(uri.fsPath)) fs.writeFileSync(uri.fsPath, '');
  const editor = await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One, preview: false });
  const keep = editor.document.getText().slice(0, from);
  await editor.edit((e) => e.replace(editor.document.validateRange(new vscode.Range(0, 0, editor.document.lineCount, 0)), keep));
  let last = 0;
  for (let i = from; i < text.length; i += 6) {
    const end = editor.document.positionAt(editor.document.getText().length);
    await editor.edit((e) => e.insert(end, text.slice(i, i + 6)), { undoStopBefore: false, undoStopAfter: false });
    editor.revealRange(new vscode.Range(end, end));
    if (Date.now() - last > 800) agentTick(), (last = Date.now());
    await sleep(18);
  }
  await editor.document.save();
}

async function start() {
  await vscode.extensions.getExtension('ThalesoMilas.pairs').activate();
  for (const id of ['workbench.action.closeSidebar', 'workbench.action.closePanel', 'workbench.action.closeAuxiliaryBar']) await run(id);
  await sleep(8000); // first index
}

module.exports = { sleep, root, signal, run, x, agentTick, type, start, vscode };
