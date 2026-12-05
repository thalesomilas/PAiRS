// Tests that run inside a real VS Code (`npm run test:vscode`). With the
// "Extension Test Runner" extension they also appear in VS Code's Testing view.
//   extension           test/vscode/*.test.js on a copy of test/vscode/fixture
//   copilot-simulation  test/vscode/copilot/*.test.js: Live Changes while a
//                       simulated coding assistant edits the demo workspace
//                       (`npx vscode-test --label copilot-simulation`).
import { defineConfig } from '@vscode/test-cli';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (...p) => fileURLToPath(new URL(`./${p.join('/')}`, import.meta.url));

// Each configuration gets its own copy of a fixture, home folder and profile.
function sandbox(name, fixture) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `pairs-vst-${name}-`));
  const workspace = path.join(scratch, 'workspace');
  const home = path.join(scratch, 'home');
  const userData = path.join(scratch, 'user-data');
  fs.mkdirSync(home, { recursive: true });
  fs.cpSync(here(...fixture), workspace, { recursive: true });
  return { workspace, home, userData };
}

const env = (s) => ({ HOME: s.home, USERPROFILE: s.home, LOCALAPPDATA: s.home });

const main = sandbox('extension', ['test', 'vscode', 'fixture']);
const copilot = sandbox('copilot', ['test', 'vscode', 'copilot', 'fixture']);
fs.mkdirSync(path.join(copilot.userData, 'User'), { recursive: true });
fs.copyFileSync(here('test', 'vscode', 'copilot', 'user-settings.json'), path.join(copilot.userData, 'User', 'settings.json'));

export default defineConfig([
  {
    label: 'extension',
    files: 'test/vscode/*.test.js',
    version: 'stable',
    workspaceFolder: main.workspace,
    // Activation installs a `pairs` launcher into the home folder: keep it out of the real one.
    env: env(main),
    launchArgs: ['--disable-extensions', `--user-data-dir=${main.userData}`],
    mocha: { ui: 'tdd', timeout: 90_000 },
  },
  {
    label: 'copilot-simulation',
    files: 'test/vscode/copilot/*.test.js',
    version: 'stable',
    workspaceFolder: copilot.workspace,
    env: env(copilot),
    launchArgs: ['--disable-extensions', `--user-data-dir=${copilot.userData}`, '--window-position=0,0', '--window-size=1280,720'],
    mocha: { ui: 'tdd', timeout: 90_000 },
  },
]);
