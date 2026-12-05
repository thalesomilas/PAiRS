/**
 * `pairs setup claude` — idempotently wires the PreToolUse hook
 * (`pairs hook pretooluse`) into `.claude/settings.json`. Merges into
 * whatever is already there rather than overwriting the file: an existing
 * `hooks` block, other event types, and any hooks other tools have already
 * registered are all preserved untouched. Safe to run repeatedly — running it
 * twice never adds a second copy of the PAiRS hook entry.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const HOOK_COMMAND = 'pairs hook pretooluse';

interface HookEntry {
  type: string;
  command: string;
  [k: string]: unknown;
}

interface HookMatcher {
  matcher?: string;
  hooks: HookEntry[];
  [k: string]: unknown;
}

interface ClaudeSettings {
  hooks?: Record<string, HookMatcher[]>;
  [k: string]: unknown;
}

function isPairsHookEntry(entry: unknown): entry is HookEntry {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    (entry as HookEntry).type === 'command' &&
    typeof (entry as HookEntry).command === 'string' &&
    (entry as HookEntry).command.trim() === HOOK_COMMAND
  );
}

/**
 * Merges the PAiRS PreToolUse hook into `settings` in place, returning
 * whether it changed anything (so the caller can report accurately instead
 * of always claiming a write happened).
 */
export function mergePreToolUseHook(settings: ClaudeSettings): { changed: boolean; settings: ClaudeSettings } {
  const out: ClaudeSettings = { ...settings, hooks: { ...(settings.hooks ?? {}) } };
  const preToolUse = [...(out.hooks!.PreToolUse ?? [])];

  const alreadyPresent = preToolUse.some((matcher) => (matcher.hooks ?? []).some(isPairsHookEntry));
  if (alreadyPresent) {
    out.hooks!.PreToolUse = preToolUse;
    return { changed: false, settings: out };
  }

  // Own matcher entry (matcher: "" = every tool call) rather than appending
  // to an existing matcher's hooks array — keeps the merge a pure addition,
  // never mutating a matcher block another tool owns.
  preToolUse.push({
    matcher: '',
    hooks: [{ type: 'command', command: HOOK_COMMAND }],
  });
  out.hooks!.PreToolUse = preToolUse;
  return { changed: true, settings: out };
}

export interface SetupClaudeResult {
  settingsPath: string;
  changed: boolean;
  created: boolean;
}

/** Reads (or initializes), merges, and writes `.claude/settings.json` under `root`. */
export async function setupClaude(root: string): Promise<SetupClaudeResult> {
  const settingsPath = path.join(root, '.claude', 'settings.json');
  let existing: ClaudeSettings = {};
  let created = false;
  try {
    const raw = await fs.readFile(settingsPath, 'utf8');
    existing = raw.trim() ? (JSON.parse(raw) as ClaudeSettings) : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    created = true;
  }

  const { changed, settings } = mergePreToolUseHook(existing);
  if (changed || created) {
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  }
  return { settingsPath, changed, created };
}
