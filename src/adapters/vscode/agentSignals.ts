/**
 * The VS Code side of AI-activity detection: turns editor events into the
 * detector's signals. Per-keystroke work is one counter bump; the marker
 * checks (hook file, Claude session folder, installed agent extensions) run on
 * a few-second timer, never on edits.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AGENT_MARKER, type AgentDetector } from '../../core/live/agentActivity';

const NOISE = /[\\/](\.git|node_modules|\.pairs|\.vscode|dist|out|build|\.claude)[\\/]/;
const MARKER_POLL_MS = 3000;
const MAX_SESSION_FILES = 300;
/** Session files older than this say nothing about "now". */
const FRESH_MS = 20_000;

function newlines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

const mtime = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

/** Newest mtime among a Claude Code project's session files (bounded). */
function newestSession(dir: string): number {
  try {
    const names = fs.readdirSync(dir);
    if (names.length > MAX_SESSION_FILES) return mtime(dir);
    let newest = 0;
    for (const n of names) newest = Math.max(newest, mtime(path.join(dir, n)));
    return newest;
  } catch {
    return 0;
  }
}

export function registerAgentSignals(context: vscode.ExtensionContext, roots: readonly string[], detector: AgentDetector, enabled: () => boolean): void {
  const open = new Set<string>(vscode.workspace.textDocuments.map((d) => d.uri.fsPath));
  const claudeDirs = roots.map((r) => path.join(os.homedir(), '.claude', 'projects', r.replace(/[^a-zA-Z0-9]/g, '-')));
  const seen = { hook: Date.now(), session: Date.now() };

  const labels = (): void => {
    detector.label('copilot', vscode.extensions.getExtension('GitHub.copilot-chat')?.isActive === true);
    detector.label('cline', vscode.extensions.getExtension('saoudrizwan.claude-dev')?.isActive === true);
    detector.label('cursor', /cursor/i.test(vscode.env.appName));
  };

  const markers = (): void => {
    for (const root of roots) {
      const m = mtime(path.join(root, '.pairs', AGENT_MARKER));
      if (m > seen.hook) {
        seen.hook = m;
        detector.hook();
      }
    }
    for (const dir of claudeDirs) {
      const m = newestSession(dir);
      if (m > seen.session && Date.now() - m < FRESH_MS) {
        seen.session = m;
        detector.claudeSession();
      }
    }
    labels();
  };

  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const onDisk = (uri: vscode.Uri): void => {
    if (!enabled() || uri.scheme !== 'file' || NOISE.test(uri.fsPath)) return;
    detector.disk(open.has(uri.fsPath));
  };

  labels();
  const marker = setInterval(() => enabled() && markers(), MARKER_POLL_MS);
  const poll = setInterval(() => enabled() && detector.poll(), 1000);

  context.subscriptions.push(
    watcher,
    watcher.onDidChange(onDisk),
    watcher.onDidCreate(onDisk),
    vscode.workspace.onDidOpenTextDocument((d) => open.add(d.uri.fsPath)),
    vscode.workspace.onDidCloseTextDocument((d) => open.delete(d.uri.fsPath)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!enabled() || e.contentChanges.length === 0 || e.document.uri.scheme !== 'file') return;
      let chars = 0;
      let lines = 0;
      for (const c of e.contentChanges) {
        chars += c.text.length;
        // Only text longer than a keystroke is worth scanning.
        if (c.text.length > 1) lines += newlines(c.text);
      }
      detector.edit({ chars, lines, active: vscode.window.activeTextEditor?.document === e.document });
    }),
    vscode.workspace.onDidSaveTextDocument((d) => {
      if (enabled() && d.uri.scheme === 'file' && !NOISE.test(d.uri.fsPath)) detector.save();
    }),
    { dispose: () => (clearInterval(marker), clearInterval(poll)) }
  );
}
