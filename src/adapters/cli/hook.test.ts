import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import { computeHookOutput } from './hook';

describe('computeHookOutput', () => {
  it('returns additionalContext JSON for a Grep call on an indexed identifier', async () => {
    const { store, root } = await indexProject({
      'src/thing.ts': `
        export function doTheThing() {
          return 1;
        }
      `,
    });
    store.dispose();

    const raw = JSON.stringify({ tool_name: 'Grep', tool_input: { pattern: 'doTheThing' }, cwd: root });
    const out = computeHookOutput(root, raw);
    expect(out).not.toBeNull();
    const parsed = JSON.parse(out!);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(parsed.hookSpecificOutput.permissionDecision).toBe('allow');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('doTheThing');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('src/thing.ts');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('who_calls/impact');
  });

  it('matches a qualified Foo.bar pattern', async () => {
    const { store, root } = await indexProject({
      'src/widget.ts': `
        export class Widget {
          render() {
            return 1;
          }
        }
      `,
    });
    store.dispose();

    const raw = JSON.stringify({ tool_name: 'Grep', tool_input: { pattern: 'Widget.render' }, cwd: root });
    const out = computeHookOutput(root, raw);
    expect(out).not.toBeNull();
    const parsed = JSON.parse(out!);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('render');
  });

  it('recognizes a Bash grep invocation of an indexed identifier', async () => {
    const { store, root } = await indexProject({
      'src/thing.ts': `
        export function doTheThing() {
          return 1;
        }
      `,
    });
    store.dispose();

    const raw = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'grep -rn doTheThing src/' }, cwd: root });
    const out = computeHookOutput(root, raw);
    expect(out).not.toBeNull();
  });

  it('recognizes a Bash rg invocation of an indexed identifier', async () => {
    const { store, root } = await indexProject({
      'src/thing.ts': `
        export function doTheThing() {
          return 1;
        }
      `,
    });
    store.dispose();

    const raw = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rg doTheThing' }, cwd: root });
    const out = computeHookOutput(root, raw);
    expect(out).not.toBeNull();
  });

  it('returns null for a non-identifier grep pattern (regex)', async () => {
    const { store, root } = await indexProject({
      'src/thing.ts': `export function doTheThing() { return 1; }`,
    });
    store.dispose();

    const raw = JSON.stringify({ tool_name: 'Grep', tool_input: { pattern: 'do.*Thing|other' }, cwd: root });
    expect(computeHookOutput(root, raw)).toBeNull();
  });

  it('returns null when the pattern is an identifier but not indexed', async () => {
    const { store, root } = await indexProject({
      'src/thing.ts': `export function doTheThing() { return 1; }`,
    });
    store.dispose();

    const raw = JSON.stringify({ tool_name: 'Grep', tool_input: { pattern: 'NotIndexedAnywhere' }, cwd: root });
    expect(computeHookOutput(root, raw)).toBeNull();
  });

  it('returns null for a tool other than Grep/Bash', async () => {
    const { store, root } = await indexProject({
      'src/thing.ts': `export function doTheThing() { return 1; }`,
    });
    store.dispose();

    const raw = JSON.stringify({ tool_name: 'Read', tool_input: { pattern: 'doTheThing' }, cwd: root });
    expect(computeHookOutput(root, raw)).toBeNull();
  });

  it('returns null (exits clean) when .pairs/index.db does not exist', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-hook-noindex-'));
    const raw = JSON.stringify({ tool_name: 'Grep', tool_input: { pattern: 'anything' }, cwd: root });
    expect(computeHookOutput(root, raw)).toBeNull();
  });

  it('returns null on malformed stdin JSON', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-hook-malformed-'));
    expect(computeHookOutput(root, 'not json{{{')).toBeNull();
  });

  it('returns null on empty stdin', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-hook-empty-'));
    expect(computeHookOutput(root, '')).toBeNull();
    expect(computeHookOutput(root, '   \n')).toBeNull();
  });

  it('never throws even given a garbage cwd inside the payload', () => {
    const raw = JSON.stringify({ tool_name: 'Grep', tool_input: { pattern: 'X' }, cwd: '\0bad' });
    expect(() => computeHookOutput('/tmp', raw)).not.toThrow();
  });
});
