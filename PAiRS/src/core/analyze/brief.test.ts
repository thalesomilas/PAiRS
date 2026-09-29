import { describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import { BRIEF_CHAR_BUDGET, buildBrief, renderBrief } from './brief';
import type { Brief } from './brief';

describe('buildBrief', () => {
  it('summarizes languages, subsystems, entry points, cycles and drift for a small multi-module project', async () => {
    const { store } = await indexProject({
      'src/main.ts': `
        import { start } from './svc/service';
        export function main() {
          start();
        }
      `,
      'src/svc/service.ts': `
        import { helper } from './util/helper';
        export function start() {
          helper();
        }
      `,
      'src/svc/util/helper.ts': `
        export function helper() {
          return 1;
        }
        export function unusedExport() {
          return 2;
        }
      `,
    });

    const brief = await buildBrief(store);

    expect(brief.totalFiles).toBeGreaterThan(0);
    expect(brief.totalSymbols).toBeGreaterThan(0);
    expect(brief.languages.length).toBeGreaterThan(0);
    expect(brief.languages.every((l) => l.files > 0)).toBe(true);
    expect(Array.isArray(brief.subsystems)).toBe(true);
    expect(Array.isArray(brief.entryPoints)).toBe(true);
    // main() is an ENTRY_POINT_NAMES match.
    expect(brief.entryPoints.some((e) => e.symbol.name === 'main' && e.reason === 'entry-point-name')).toBe(true);
    expect(typeof brief.cycleCount).toBe('number');
    expect(typeof brief.driftRatioPct).toBe('number');
    expect(brief.suggestedCommands.length).toBeGreaterThan(0);
    expect(brief.suggestedCommands.length).toBeLessThanOrEqual(3);
  });

  it('renders prose under the hard character budget', async () => {
    const { store } = await indexProject({
      'src/main.ts': `
        export function main() {
          return 1;
        }
      `,
    });
    const brief = await buildBrief(store);
    const prose = renderBrief(brief);
    expect(prose.length).toBeLessThanOrEqual(BRIEF_CHAR_BUDGET);
    expect(prose).toContain('PAiRS brief');
    expect(prose).toContain('Suggested next commands:');
  });

  it('handles an empty/near-empty index without throwing', async () => {
    const { store } = await indexProject({
      'README.md': '# nothing indexable here',
    });
    const brief = await buildBrief(store);
    const prose = renderBrief(brief);
    expect(prose).toContain('PAiRS brief');
    expect(prose.length).toBeLessThanOrEqual(BRIEF_CHAR_BUDGET);
  });
});

describe('buildBrief hub filtering (architect review fixes)', () => {
  it('excludes symbols declared in test files from subsystem hubs, even when heavily referenced', async () => {
    const { store } = await indexProject({
      'src/util/helper.ts': `
        export function helper() {
          return 1;
        }
      `,
      'src/util/helper.test.ts': `
        import { helper } from './helper';
        export function fakeExtractor() {
          helper();
          helper();
          helper();
          return fakeExtractor;
        }
        fakeExtractor();
        fakeExtractor();
        fakeExtractor();
      `,
    });

    const brief = await buildBrief(store);
    const allHubNames = brief.subsystems.flatMap((s) => s.hubs.map((h) => h.symbol.qualified || h.symbol.name));
    expect(allHubNames).not.toContain('fakeExtractor');
    expect(allHubNames.some((n) => n.includes('fakeExtractor'))).toBe(false);
  });

  it('excludes symbols nested inside a function/method body from subsystem hubs', async () => {
    const { store } = await indexProject({
      'src/store/indexAdd.ts': `
        export class Store {
          static indexAdd(): void {
            const push = (x: number): number => x + 1;
            push(1);
            push(2);
            push(3);
            push(4);
          }
        }
      `,
      'src/main.ts': `
        import { Store } from './store/indexAdd';
        Store.indexAdd();
        Store.indexAdd();
      `,
    });

    const brief = await buildBrief(store);
    const allHubNames = brief.subsystems.flatMap((s) => s.hubs.map((h) => h.symbol.qualified || h.symbol.name));
    // The nested closure `push` has high in-function fan-in but is not a
    // top-level or class-member symbol — it must never surface as a hub.
    expect(allHubNames.some((n) => n.includes('push'))).toBe(false);
    // The containing method itself is a legitimate top-level/class-member
    // symbol and remains eligible.
    expect(allHubNames.some((n) => n.includes('indexAdd'))).toBe(true);
  });
});

describe('suggestCommands entry-point disambiguation', () => {
  it('suggests context_pack --path (not a bare name) for the seed entry point', async () => {
    const { store } = await indexProject({
      'src/main.ts': `
        export function main() {
          return 1;
        }
      `,
      'src/other.ts': `
        export function main() {
          return 2;
        }
      `,
    });

    const brief = await buildBrief(store);
    const pathCmd = brief.suggestedCommands.find((c) => c.includes('context_pack'));
    expect(pathCmd).toBeDefined();
    expect(pathCmd).toContain('--path');
    // Must not be the ambiguous bare-name form that matches both main()s.
    expect(pathCmd).not.toMatch(/context_pack "main"/);
  });

  it('sorts entry points with src/ ahead of scripts/, so the suggested command targets a src/ file', async () => {
    const { store } = await indexProject({
      'scripts/build.ts': `
        export function main() {
          return 1;
        }
      `,
      'src/index.ts': `
        export function main() {
          return 2;
        }
      `,
    });

    const brief = await buildBrief(store);
    expect(brief.entryPoints[0]?.symbol.file.startsWith('src/')).toBe(true);
    const pathCmd = brief.suggestedCommands.find((c) => c.includes('context_pack'));
    expect(pathCmd).toContain('src/index.ts');
  });
});

describe('renderBrief size cap', () => {
  it('truncates prose that would exceed the budget, cutting at a newline and noting truncation', () => {
    const hugeBrief: Brief = {
      languages: [{ lang: 'typescript', files: 999, symbols: 9999 }],
      totalFiles: 999,
      totalSymbols: 9999,
      fuzzyRate: 0.1,
      subsystems: Array.from({ length: 6 }, (_, i) => ({
        id: i + 1,
        modules: Array.from({ length: 20 }, (_, j) => `src/subsystem${i}/module${j}`),
        layer: i,
        mainFolder: `src/subsystem${i}/module0`,
        hubs: Array.from({ length: 5 }, (_, k) => ({
          symbol: {
            id: i * 100 + k,
            name: `hubSymbol${i}_${k}`,
            qualified: `Subsystem${i}.hubSymbol${i}_${k}WithAVeryLongQualifiedNameToPadOutCharacters`,
            kind: 'function',
            lang: 'typescript',
            file: `src/subsystem${i}/module0/file${k}.ts`,
            startLine: 10 + k,
            endLine: 20 + k,
            signature: `function hubSymbol${i}_${k}(a: string, b: number, c: boolean): void`,
            doc: 'A moderately long doc comment describing what this hub symbol does, repeated for padding purposes.',
          } as unknown as Brief['entryPoints'][number]['symbol'],
          fanIn: 100 - k,
        })),
      })),
      entryPoints: Array.from({ length: 8 }, (_, i) => ({
        symbol: {
          id: i,
          name: `entry${i}`,
          qualified: `Entry${i}.entry${i}WithAVeryLongQualifiedNameForPadding`,
          kind: 'function',
          lang: 'typescript',
          file: `src/entry${i}.ts`,
          startLine: 1,
          endLine: 5,
          signature: `function entry${i}(): void`,
          doc: 'Entry point doc comment, also padded to add length to the rendered brief output.',
        } as unknown as Brief['entryPoints'][number]['symbol'],
        reason: 'exported-no-callers' as const,
      })),
      cycleCount: 3,
      driftRatioPct: 42,
      layoutAgreementPct: 55,
      suggestedCommands: [
        'pairs module_map --boundary "src/a -> src/b"  # inspect the first module cycle',
        'pairs context_pack --path "src/entry0.ts"  # orient around a likely entry point',
        'pairs module_map  # full subsystem/cycle/drift view',
      ],
    };

    const prose = renderBrief(hugeBrief);
    expect(prose.length).toBeLessThanOrEqual(BRIEF_CHAR_BUDGET);
    expect(prose).toContain('brief truncated at');
  });
});
