// Tests that run inside a real VS Code (`npm run test:vscode`). With the
// "Extension Test Runner" extension they also appear in VS Code's Testing view.
import { defineConfig } from '@vscode/test-cli';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-vst-'));
const workspace = path.join(scratch, 'workspace');
const home = path.join(scratch, 'home');
fs.mkdirSync(home, { recursive: true });
fs.cpSync(fileURLToPath(new URL('./test/vscode/fixture', import.meta.url)), workspace, { recursive: true });

export default defineConfig({
  label: 'extension',
  files: 'test/vscode/*.test.js',
  version: 'stable',
  workspaceFolder: workspace,
  // Activation installs a `pairs` launcher into the home folder: keep it out of the real one.
  env: { HOME: home, USERPROFILE: home, LOCALAPPDATA: home },
  launchArgs: ['--disable-extensions', `--user-data-dir=${path.join(scratch, 'user-data')}`],
  mocha: { ui: 'tdd', timeout: 90_000 },
});
