// Coverage for the commands, Language Model Tools and views that the
// extension.test.js suite does not reach: every declared command runs, the
// tools declared in package.json are registered and answer, the module map
// and Relations views open, and an agent marker reveals Live Changes.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const EXTENSION_ID = 'ThalesoMilas.pairs';
const root = () => vscode.workspace.workspaceFolders[0].uri.fsPath;
const file = (rel) => path.join(root(), rel);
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

const tabsLabelled = (label) => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label === label);

// Runs a command that opens a quick input or quick pick, then dismisses it.
// The command must finish (and not reject) once the picker is closed.
async function openAndDismiss(id, ...args) {
  const done = Promise.resolve(run(id, ...args));
  await sleep(1000);
  await run('workbench.action.closeQuickOpen');
  const settled = await Promise.race([done.then(() => true), sleep(10_000).then(() => false)]);
  assert.ok(settled, `${id} did not finish after its picker was dismissed`);
}

async function invokeTool(name, input) {
  const result = await vscode.lm.invokeTool(name, { input, toolInvocationToken: undefined });
  return result.content.map((p) => p.value ?? '').join('\n');
}

suite('PAiRS commands, tools and views', () => {
  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'extension under test is not loaded');
    await extension.activate();
    await until('the first index', async () => {
      const uri = vscode.Uri.file(file('src/auth.ts'));
      await vscode.workspace.openTextDocument(uri);
      const lenses = (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri, 100)) ?? [];
      return lenses.some((l) => l.command?.title === '1 caller');
    });
  });

  test('every command declared in package.json is registered', async () => {
    const declared = vscode.extensions.getExtension(EXTENSION_ID).packageJSON.contributes.commands.map((c) => c.command);
    const registered = await vscode.commands.getCommands(true);
    const missing = declared.filter((id) => !registered.includes(id));
    assert.deepStrictEqual(missing, [], 'declared commands without a handler');
  });

  test('registers exactly the Language Model Tools declared in package.json', async () => {
    const declared = vscode.extensions.getExtension(EXTENSION_ID).packageJSON.contributes.languageModelTools.map((t) => t.name).sort();
    const registered = vscode.lm.tools
      .map((t) => t.name)
      .filter((name) => name.startsWith('pairs_'))
      .sort();
    assert.ok(declared.length >= 17, `expected the full tool set, got ${declared.length}`);
    assert.deepStrictEqual(registered, declared);
    for (const name of ['pairs_call_path', 'pairs_class_info']) {
      assert.ok(declared.includes(name), `${name} must be declared`);
    }
  });

  test('find_symbol, call_path and class_info answer through the LM API', async () => {
    const symbol = await invokeTool('pairs_find_symbol', { name: 'login' });
    assert.match(symbol, /login/);
    assert.match(symbol, /auth\.ts/);

    const callers = await invokeTool('pairs_call_path', { name: 'checkPassword' });
    assert.match(callers, /login/, 'checkPassword is called by login');

    const cls = await invokeTool('pairs_class_info', { name: 'BaseStore' });
    assert.match(cls, /BaseStore/);
  });

  test('a tool error comes back as text, not as a thrown failure', async () => {
    const text = await invokeTool('pairs_get_symbol', { name: '' });
    assert.match(text, /Error/);
  });

  test('the module map opens in one webview and is reused on the next run', async () => {
    const label = `PAiRS Module Map — ${vscode.workspace.workspaceFolders[0].name}`;
    await run('pairs.moduleMap');
    await until('the module map tab', () => tabsLabelled(label).length > 0, 10_000);
    await run('pairs.moduleMap');
    await sleep(500);
    assert.strictEqual(tabsLabelled(label).length, 1, 'a second run must reveal the existing map, not open another');
    await vscode.window.tabGroups.close(tabsLabelled(label));
  });

  test('showRelations switches the Relations window on and focuses it', async () => {
    const config = () => vscode.workspace.getConfiguration('pairs.relations');
    const before = config().inspect('enabled').globalValue;
    try {
      await run('pairs.showRelations');
      await until('the Relations setting', async () => config().get('enabled') === true, 10_000);
    } finally {
      await config().update('enabled', before, vscode.ConfigurationTarget.Global);
    }
  });

  test('the Live Changes activity view can be focused and cleared', async () => {
    await run('pairs.openLiveView');
    await run('pairs.activity.focus');
    await run('pairs.clearActivity');
  });

  test('showMenu and findSymbol open their pickers and dismiss cleanly', async () => {
    await openAndDismiss('pairs.showMenu');
    await openAndDismiss('pairs.findSymbol');
  });

  test('an agent marker reveals Live Changes when the panel is closed', async () => {
    const label = 'PAiRS Live Changes';
    for (const tab of tabsLabelled(label)) await vscode.window.tabGroups.close(tab);
    await until('the panel closed', async () => tabsLabelled(label).length === 0, 5_000);
    const marker = file('.pairs/agent-activity');
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, String(Date.now()));
    await until('the Live Changes panel to reopen for the agent', () => tabsLabelled(label).length > 0, 20_000);
  });

  // Last: rebuilding drops the index, so the lens check runs against the new one.
  test('reindex and rebuildIndex run and leave a working index', async () => {
    await run('pairs.reindex');
    await run('pairs.rebuildIndex');
    await until('the index after rebuild', async () => {
      const uri = vscode.Uri.file(file('src/auth.ts'));
      const lenses = (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri, 100)) ?? [];
      return lenses.some((l) => l.command?.title === '1 caller');
    });
  });
});
