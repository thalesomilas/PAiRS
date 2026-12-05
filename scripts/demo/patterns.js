// Patterns and anti-patterns: a class diagram exported from the editor, then
// the same facts from the CLI an agent uses.
const path = require('node:path');
const { sleep, root, signal, run, x, start, vscode } = require('./common');

exports.run = async () => {
  await start();
  const file = vscode.Uri.file(path.join(root(), 'src/billing/pricing.ts'));
  const editor = await vscode.window.showTextDocument(file, { viewColumn: vscode.ViewColumn.One, preview: false });
  await run('notifications.clearAll');
  signal('start');
  await sleep(1500);
  editor.selection = new vscode.Selection(17, 15, 17, 15); // on PriceCalculator
  await sleep(800);
  void run('pairs.exportDiagram');
  await sleep(1800);
  x('key', 'Down', 'Down', 'Down');
  await sleep(1200);
  x('key', 'Return'); // Class diagram of this folder
  await sleep(1500);
  await run('notifications.clearAll');
  // Point at the stereotypes PAiRS added: an anti-pattern, then a pattern.
  for (const tag of ['God class', 'Strategy']) {
    const doc = vscode.window.activeTextEditor;
    const line = doc.document.getText().split('\n').findIndex((l) => l.includes(tag));
    doc.selection = new vscode.Selection(line, 0, line, 200);
    doc.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenter);
    await sleep(3500);
  }
  // Then what the diagram actually looks like.
  await run('markdown.showPreviewToSide');
  await sleep(3000);
  await run('workbench.action.toggleMaximizeEditorGroup');
  await sleep(6000);
  await run('workbench.action.toggleMaximizeEditorGroup');
  const term = vscode.window.createTerminal({ name: 'pairs', shellPath: '/bin/bash', shellArgs: ['--norc', '--noprofile'], env: { PS1: '$ ' } });
  term.show();
  await run('workbench.action.toggleMaximizedPanel');
  await sleep(1500);
  term.sendText(`clear; pairs() { node ${process.env.PAIRS_CLI} "$@"; }; clear`);
  await sleep(1000);
  term.sendText('pairs class_info PriceCalculator');
  await sleep(4500);
  term.sendText('clear');
  term.sendText('pairs analyze --kind anti_patterns');
  await sleep(6000);
  signal('stop');
  await sleep(1500);
};
