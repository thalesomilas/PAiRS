import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergePreToolUseHook, setupClaude } from './setup';

describe('mergePreToolUseHook', () => {
  it('adds a PreToolUse hook entry to empty settings', () => {
    const { changed, settings } = mergePreToolUseHook({});
    expect(changed).toBe(true);
    expect(settings.hooks?.PreToolUse).toHaveLength(1);
    expect(settings.hooks?.PreToolUse?.[0]?.hooks[0]).toEqual({ type: 'command', command: 'pairs hook pretooluse' });
  });

  it('is idempotent — merging twice does not duplicate the hook', () => {
    const first = mergePreToolUseHook({});
    const second = mergePreToolUseHook(first.settings);
    expect(second.changed).toBe(false);
    expect(second.settings.hooks?.PreToolUse).toHaveLength(1);
  });

  it('preserves existing top-level keys untouched', () => {
    const existing = { permissions: { allow: ['Bash'] }, someOtherKey: 42 };
    const { settings } = mergePreToolUseHook(existing);
    expect(settings.permissions).toEqual({ allow: ['Bash'] });
    expect(settings.someOtherKey).toBe(42);
  });

  it('preserves other PreToolUse matchers and other hook event types', () => {
    const existing = {
      hooks: {
        PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'some-other-tool run' }] }],
        PostToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'echo done' }] }],
      },
    };
    const { changed, settings } = mergePreToolUseHook(existing);
    expect(changed).toBe(true);
    expect(settings.hooks?.PreToolUse).toHaveLength(2);
    expect(settings.hooks?.PreToolUse?.[0]).toEqual(existing.hooks.PreToolUse[0]);
    expect(settings.hooks?.PostToolUse).toEqual(existing.hooks.PostToolUse);
  });

  it('detects an already-present PAiRS hook even if placed in a differently-shaped matcher', () => {
    const existing = {
      hooks: {
        PreToolUse: [
          { matcher: 'Grep|Bash', hooks: [{ type: 'command', command: 'pairs hook pretooluse' }, { type: 'command', command: 'other-hook' }] },
        ],
      },
    };
    const { changed, settings } = mergePreToolUseHook(existing);
    expect(changed).toBe(false);
    expect(settings.hooks?.PreToolUse).toHaveLength(1);
  });
});

describe('setupClaude', () => {
  it('creates .claude/settings.json when absent', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-setup-'));
    const result = await setupClaude(root);
    expect(result.created).toBe(true);
    expect(result.changed).toBe(true);
    const raw = await fsp.readFile(result.settingsPath, 'utf8');
    const parsed = JSON.parse(raw);
    expect(parsed.hooks.PreToolUse[0].hooks[0].command).toBe('pairs hook pretooluse');
  });

  it('merges into an existing settings.json without dropping other keys', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-setup-'));
    await fsp.mkdir(path.join(root, '.claude'), { recursive: true });
    await fsp.writeFile(
      path.join(root, '.claude', 'settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash'] } }, null, 2)
    );

    const result = await setupClaude(root);
    expect(result.created).toBe(false);
    expect(result.changed).toBe(true);

    const raw = await fsp.readFile(result.settingsPath, 'utf8');
    const parsed = JSON.parse(raw);
    expect(parsed.permissions).toEqual({ allow: ['Bash'] });
    expect(parsed.hooks.PreToolUse[0].hooks[0].command).toBe('pairs hook pretooluse');
  });

  it('running twice is idempotent — second run reports no change and does not duplicate', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pairs-setup-'));
    await setupClaude(root);
    const before = await fsp.readFile(path.join(root, '.claude', 'settings.json'), 'utf8');

    const second = await setupClaude(root);
    expect(second.changed).toBe(false);
    expect(second.created).toBe(false);

    const after = await fsp.readFile(path.join(root, '.claude', 'settings.json'), 'utf8');
    expect(after).toBe(before);
    const parsed = JSON.parse(after);
    expect(parsed.hooks.PreToolUse).toHaveLength(1);
  });
});
