// Films a README GIF: a real VS Code on a virtual X display, driven by
// demo/<scene>.js on the demo/project.js shop. Linux only; needs Xvfb, ffmpeg
// and python3. `npm run record-demo -- live|map|patterns`.
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-demo-'));
const dir = (...p) => path.join(scratch, ...p);
const DISPLAY = ':93';
const SIZE = '1280x720';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const require = createRequire(import.meta.url);
const scene = process.argv[2] ?? 'live';
const GIF = { live: 'live-changes.gif', map: 'project-map.gif', patterns: 'patterns.gif' }[scene];
if (!GIF) throw new Error(`scene must be live, map or patterns (got ${scene})`);
require('./demo/project.js').create(dir('workspace'));
fs.mkdirSync(dir('home'));
fs.mkdirSync(dir('user-data', 'User'), { recursive: true });
fs.writeFileSync(
  dir('user-data', 'User', 'settings.json'),
  JSON.stringify({
    'workbench.colorTheme': 'Default Dark Modern',
    'workbench.startupEditor': 'none',
    'workbench.activityBar.location': 'hidden',
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'workbench.layoutControl.enabled': false,
    'window.commandCenter': false,
    'window.zoomLevel': 0.5,
    'chat.disableAIFeatures': true,
    'editor.minimap.enabled': false,
    'editor.fontSize': 14,
    'editor.autoClosingBrackets': 'never',
    'editor.autoIndent': 'none',
    'editor.quickSuggestions': { other: false },
    'editor.suggestOnTriggerCharacters': false,
    'security.workspace.trust.enabled': false,
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'git.enabled': false,
    'pairs.relations.enabled': false,
    'pairs.liveView.agentIdleSeconds': 8,
    'terminal.integrated.fontSize': 14,
  })
);

const xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', `${SIZE}x24`, '-nolisten', 'tcp'], { stdio: 'ignore' });
let ffmpeg;
const film = dir('film.mkv');
const watch = (async () => {
  while (!fs.existsSync(dir('start'))) await sleep(200);
  ffmpeg = spawn('ffmpeg', ['-y', '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '10', '-video_size', SIZE, '-i', DISPLAY, '-c:v', 'ffv1', film], { stdio: ['pipe', 'ignore', 'ignore'] });
  while (!fs.existsSync(dir('stop'))) await sleep(200);
  ffmpeg.stdin.write('q');
  await new Promise((r) => ffmpeg.on('exit', r));
})();

try {
  await sleep(1000);
  const vscodeExecutablePath = await downloadAndUnzipVSCode({ version: 'stable', cachePath: path.join(repo, '.vscode-test') });
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: repo,
    extensionTestsPath: path.join(repo, `scripts/demo/${scene}.js`),
    // An empty WAYLAND_DISPLAY keeps the window off a real Wayland desktop.
    extensionTestsEnv: { DISPLAY, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', HOME: dir('home'), PAIRS_DEMO_DIR: scratch, PAIRS_CLI: path.join(repo, 'dist/cli.js'), PAIRS_DEMO_PLAN: process.env.PAIRS_DEMO_PLAN ?? '' },
    launchArgs: [dir('workspace'), '--ozone-platform=x11', '--disable-gpu', '--disable-extensions', `--user-data-dir=${dir('user-data')}`, '--window-position=0,0', `--window-size=${SIZE.replace('x', ',')}`],
  });
  await watch;
  const gif = path.join(repo, 'assets', GIF);
  execFileSync('ffmpeg', ['-y', '-i', film, '-vf', 'fps=8,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', gif], { stdio: 'ignore' });
  console.log(`${gif} (${Math.round(fs.statSync(gif).size / 1024)} KB), frames kept in ${film}`);
} finally {
  ffmpeg?.kill();
  xvfb.kill();
}
