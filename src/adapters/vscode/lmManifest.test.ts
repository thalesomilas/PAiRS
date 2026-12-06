/**
 * package.json's `languageModelTools` is generated (npm run sync-lm-tools) and
 * shipped with every Copilot request: it must match tools.ts exactly and stay
 * inside its size budget.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_TOOL_NAMES } from '../../core/tools/tools';
import { lmToolManifest } from './lmManifest';

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8'));

describe('Language Model Tools manifest', () => {
  it('package.json matches the agent tools in tools.ts (run npm run sync-lm-tools)', () => {
    expect(pkg.contributes.languageModelTools).toEqual(lmToolManifest());
    expect(pkg.contributes.configuration.properties['pairs.disabledTools'].items.enum).toEqual([...AGENT_TOOL_NAMES]);
  });

  it('stays inside its size budget (descriptions + input schemas ship with every request)', () => {
    const entries = lmToolManifest();
    const desc = entries.reduce((n, e) => n + e.modelDescription.length, 0);
    const schema = entries.reduce((n, e) => n + JSON.stringify(e.inputSchema).length, 0);
    expect(entries.length).toBeLessThanOrEqual(10);
    expect(desc).toBeLessThan(1500);
    expect(schema).toBeLessThan(5500);
    for (const e of entries) expect(e.modelDescription.length).toBeLessThanOrEqual(200);
  });
});
