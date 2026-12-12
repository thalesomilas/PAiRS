import { describe, expect, it } from 'vitest';
import { moduleMapHtml } from './moduleMapHtml';
import { moduleMapFromEdges } from './moduleMap';
import type { ModuleMap } from './moduleMap';
import type { Atlas } from './atlas';

/** Build through moduleMapFromEdges so the fixture can't drift from the real shape. */
function mapOf(modules: string[], edges: Array<[string, string, number]>): ModuleMap {
  return moduleMapFromEdges(
    modules,
    edges.map(([from, to, weight]) => ({ from, to, weight }))
  );
}

describe('moduleMapHtml', () => {
  it('adds a colour-by overlay and module card data from the project map, escaped', () => {
    const map = mapOf(['src/a', 'src/b'], [['src/a', 'src/b', 3]]);
    const row = { module: 'src/a', layer: 0, files: 2, symbols: 9, fanIn: 0, fanOut: 1, inCycle: false, publicSurface: 3, externalDeps: { count: 0, top: [] }, testRatio: 0.5, churn: { commits: 4, lines: 80 }, hotspots: [], antiPatterns: null, risk: 42, why: '</script><b>x' };
    const a: Atlas = { rows: [row], totalModules: 2, cycles: [], layerViolations: [], totals: { modules: 2, files: 2, symbols: 9, commits: 4, lines: 80, hasChurn: true } };
    const html = moduleMapHtml(map, 'n', a);
    expect(html).toContain('<select id="colorBy">');
    expect(html).toContain('churn (90 days)');
    expect(html).not.toContain('anti-patterns</option>');
    expect(html).toContain('\\u003c/script>\\u003cb>x');
    expect(html.match(/<\/script>/g)!.length).toBe(2);
    expect(moduleMapHtml(map, 'n')).not.toContain('id="colorBy"');
  });

  it('renders modules, edges, and marks drift', () => {
    // Two tightly-coupled pairs joined by one weak edge: Louvain finds two
    // subsystems, so the bridge is drift and the pair edges are ordinary deps.
    const map = mapOf(
      ['src/a', 'src/b', 'src/c', 'src/d'],
      [
        ['src/a', 'src/b', 10],
        ['src/c', 'src/d', 10],
        ['src/a', 'src/c', 1],
      ]
    );
    const html = moduleMapHtml(map);
    expect(html).toContain('src/a');
    expect(html).toContain('class="edge drift"'); // cross-subsystem edge is red
    expect(html).toContain('class="edge dep"');
    expect(html).toContain(`drift ${(map.driftRatio * 100).toFixed(0)}%`);
    expect(html).toContain('layout agreement');
    expect(html).toContain('<script'); // interactive: search, weight slider, collapse, focus, reveal
    expect(html).toContain('data-module="src/a"');
    expect(html).toContain('acquireVsCodeApi');
  });

  it('draws cycle edges as cycles, not as ordinary drift', () => {
    const map = mapOf(
      ['a', 'b'],
      [
        ['a', 'b', 4],
        ['b', 'a', 4],
      ]
    );
    const html = moduleMapHtml(map);
    expect(map.cycles).toEqual([['a', 'b']]);
    expect(html).toContain('class="edge cyc"');
    expect(html).not.toContain('class="edge drift"');
    expect(html).toContain('1 cycle(s)');
    expect(html).toContain('incycle');
  });

  it('shows per-module fan-in/fan-out and arrow direction', () => {
    const html = moduleMapHtml(mapOf(['a', 'b', 'c'], [['a', 'b', 2], ['c', 'b', 2]]));
    expect(html).toContain('marker-end="url(#arrow-'); // edges are directed, visibly
    expect(html).toContain('2 module(s) depend on it'); // b's tooltip
    expect(html).toContain('instability');
  });

  it('offers a refresh action and re-enables it if refreshing fails', () => {
    const html = moduleMapHtml(mapOf(['a'], []));
    expect(html).toContain('id="refresh"');
    expect(html).toContain("type: 'refresh'");
    expect(html).toContain("event.data.type === 'refreshFailed'");
  });

  it('emits a syntactically valid inline script', () => {
    // The webview fails silently on a script syntax error — the map renders
    // and simply stops responding to every control. Compile it here (Function
    // parses without executing) so a typo can't ship as "the filters broke".
    const body = /<script nonce="[^"]*">([\s\S]*?)<\/script>/.exec(moduleMapHtml(mapOf(['a', 'b'], [['a', 'b', 1]])))?.[1];
    expect(body).toBeTruthy();
    expect(() => new Function(body!)).not.toThrow();
  });

  it('escapes module names', () => {
    expect(moduleMapHtml(mapOf(['a<b'], []))).toContain('a&lt;b');
  });

  it('escapes quotes and angle brackets in cycle-cut tooltips', () => {
    const name = 'a"<b';
    const map = mapOf(
      [name, 'c'],
      [
        [name, 'c', 3],
        ['c', name, 3],
      ]
    );
    expect(map.cycleCuts.length).toBeGreaterThan(0);
    const html = moduleMapHtml(map);
    expect(html).not.toContain(name);
    expect(html).toContain('a&quot;&lt;b');
  });

  it('sets a CSP whose nonce matches the script tag', () => {
    const html = moduleMapHtml(mapOf(['a', 'b'], [['a', 'b', 1]]));
    const nonce = /script-src 'nonce-([^']+)'/.exec(html)?.[1];
    expect(nonce).toBeTruthy();
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain(`<script nonce="${nonce}">`);
  });

  it('uses a caller-supplied nonce for both CSP and script', () => {
    const html = moduleMapHtml(mapOf(['a', 'b'], [['a', 'b', 1]]), 'abc123');
    expect(html).toContain(`script-src 'nonce-abc123'`);
    expect(html).toContain('<script nonce="abc123">');
  });

  it('renders an empty map without crashing', () => {
    const html = moduleMapHtml(mapOf([], []));
    expect(html).toContain('0 modules');
    expect(html).toContain('0 cycle(s)');
  });
});
