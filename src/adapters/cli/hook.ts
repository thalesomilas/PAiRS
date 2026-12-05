/**
 * `pairs hook pretooluse` — a Claude Code PreToolUse hook. Reads the hook's
 * JSON payload from stdin; if the tool about to run is a plain grep (the
 * `Grep` tool, or a `Bash` invocation of `grep`/`rg`) searching for something
 * that looks like a single identifier or qualified name PAiRS already has
 * indexed, it nudges the agent toward the graph instead: prints matching
 * definitions (file:line + signature) and a one-line tip to use
 * `who_calls`/`impact`, via `hookSpecificOutput.additionalContext`.
 *
 * This never blocks: `permissionDecision` is always `"allow"` when we say
 * anything at all, and on no match / no index / any error we print nothing
 * and exit 0 — Claude Code then proceeds exactly as if no hook existed. Fail
 * open is the whole design: this is a hint layered on top of the tool call,
 * never a gate in front of it, and it must never be slower than opening one
 * SQLite file read-only, or add latency an agent notices.
 *
 * Deliberately NOT built on SqliteCodeStore.open(): that calls migrate(),
 * which has write side effects (creates the schema if missing/stale) — wrong
 * for a hook that must be read-only and silent when `.pairs/index.db` simply
 * isn't there yet. Opens node:sqlite's DatabaseSync directly with
 * `{ readOnly: true }` instead, which throws (caught, fails open) rather than
 * creating anything on a missing path.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { AGENT_MARKER } from '../../core/live/agentActivity';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';

const nodeRequire = createRequire(__filename);
type SqliteModule = { DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => DatabaseSyncType };
function sqlite(): SqliteModule {
  return nodeRequire('node:sqlite') as SqliteModule;
}

/** Same rationale as sqliteDriver.ts's silencer: this hook runs on every matching tool call, so the experimental-feature warning would be constant noise on stderr. */
function silenceSqliteExperimentalWarning(): void {
  const anyProc = process as NodeJS.Process & { __pairsSqliteWarnPatched?: boolean };
  if (anyProc.__pairsSqliteWarnPatched === true) return;
  anyProc.__pairsSqliteWarnPatched = true;
  const original = process.emitWarning.bind(process);
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]): void => {
    const text = typeof warning === 'string' ? warning : warning.message;
    if (/SQLite is an experimental feature/i.test(text)) return;
    (original as (w: string | Error, ...r: unknown[]) => void)(warning, ...rest);
  }) as typeof process.emitWarning;
}

const MAX_MATCHES = 5;

/** Matches a bare identifier or a `Foo.bar` / `Foo::bar` qualified name — not a general regex. */
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*((\.|::)[A-Za-z_][A-Za-z0-9_]*)*$/;

interface PreToolUseInput {
  tool_name?: string;
  tool_input?: {
    pattern?: string;
    command?: string;
    [k: string]: unknown;
  };
  cwd?: string;
}

interface SymbolMatchRow {
  name: string;
  qualified: string | null;
  kind: string | null;
  file: string;
  startLine: number | null;
  signature: string | null;
}

/** Extracts the search pattern from a Grep tool call, or from a Bash command running grep/rg. Returns null if this isn't a plain-text grep-like call. */
function extractPattern(input: PreToolUseInput): string | null {
  const toolName = input.tool_name;
  const toolInput = input.tool_input ?? {};
  if (toolName === 'Grep') {
    return typeof toolInput.pattern === 'string' ? toolInput.pattern : null;
  }
  if (toolName === 'Bash') {
    const command = typeof toolInput.command === 'string' ? toolInput.command : '';
    // Only the simple, common shapes: `grep foo ...` / `rg foo ...`, possibly
    // piped from something. Anything more elaborate (flags before the
    // pattern, multiple commands) is left alone — the hook only needs to
    // catch the common case, not parse a full shell grammar.
    const match = /(?:^|[;&|]\s*)(?:grep|rg)\s+(?:-[A-Za-z]+\s+)*(['"]?)([^\s'"]+)\1/.exec(command);
    return match ? match[2]! : null;
  }
  return null;
}

/** Looks up a matched identifier/qualified name against the index, read-only, capped at MAX_MATCHES. Returns null on any error (including "no such table", "unable to open database file"). */
function lookupSymbols(dbPath: string, pattern: string): SymbolMatchRow[] | null {
  let db: DatabaseSyncType | null = null;
  try {
    silenceSqliteExperimentalWarning();
    db = new (sqlite().DatabaseSync)(dbPath, { readOnly: true });
    const stmt = db.prepare(
      `SELECT name, qualified, kind, file, startLine, signature
       FROM Symbol
       WHERE (name = ? OR qualified = ?) AND kind <> 'module'
       ORDER BY (qualified = ?) DESC, file, startLine
       LIMIT ?`
    );
    const rows = stmt.all(pattern, pattern, pattern, MAX_MATCHES) as unknown as SymbolMatchRow[];
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* fail open even on close */
    }
  }
}

function formatContext(pattern: string, rows: SymbolMatchRow[]): string {
  const lines = rows.map((r) => {
    const label = r.qualified || r.name;
    const sig = r.signature ? ` ${r.signature}` : '';
    return `  ${label} [${r.kind ?? 'symbol'}] ${r.file}:${r.startLine ?? '?'}${sig}`;
  });
  return [
    `PAiRS: "${pattern}" is an indexed symbol — grep only finds text, not renamed references or the call graph.`,
    ...lines,
    `Tip: use pairs who_calls/impact "${pattern}" for callers/blast-radius instead of grepping.`,
  ].join('\n');
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    // A hook invoked with no stdin piped (e.g. a terminal) would otherwise
    // hang; fail open with an empty payload instead.
    process.stdin.on('error', () => resolve(data));
  });
}

/**
 * Pure decision function: given the workspace root and the raw stdin payload
 * (already read), returns the JSON line to print, or null to print nothing.
 * Kept separate from stdin/stdout plumbing so it's directly unit-testable —
 * every fail-open path (malformed JSON, non-identifier pattern, missing
 * index, no match, a query error) is a `null` return here, never a throw.
 */
export function computeHookOutput(root: string, raw: string): string | null {
  try {
    if (!raw.trim()) return null;
    let input: PreToolUseInput;
    try {
      input = JSON.parse(raw) as PreToolUseInput;
    } catch {
      return null;
    }

    const pattern = extractPattern(input);
    if (!pattern || !IDENTIFIER_RE.test(pattern)) return null;

    const dbPath = path.join(input.cwd || root, '.pairs', 'index.db');
    if (!fs.existsSync(dbPath)) return null;

    const rows = lookupSymbols(dbPath, pattern);
    if (!rows) return null;

    const additionalContext = formatContext(pattern, rows);
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        additionalContext,
      },
    });
  } catch {
    // Fail open: any unexpected error yields silence, exactly as if the hook
    // were absent.
    return null;
  }
}

/** Best effort: the Live Changes view reads this file's mtime as "an agent is working". */
export function touchAgentMarker(root: string): void {
  try {
    const dir = path.join(root, '.pairs');
    if (!fs.existsSync(dir)) return;
    const file = path.join(dir, AGENT_MARKER);
    const now = new Date();
    if (fs.existsSync(file)) fs.utimesSync(file, now, now);
    else fs.writeFileSync(file, '');
  } catch {
    // never disturb the hook
  }
}

/** `pairs hook pretooluse` entry point. Always exits 0; never throws past this function. */
export async function runPreToolUseHook(root: string): Promise<void> {
  try {
    const raw = await readStdin();
    touchAgentMarker(root);
    const out = computeHookOutput(root, raw);
    if (out) process.stdout.write(`${out}\n`);
  } catch {
    // Fail open: stdin reading itself must never take the process down.
    return;
  }
}
