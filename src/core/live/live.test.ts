import * as vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { Scene, SceneNode } from './capture';
import { narrate } from './narrate';
import { playerHtml } from './playerHtml';
import { headerLine, parseRecording, planRetention, recordingName, sceneLine } from './recording';
import { layout, MAX_BOXES, playScene } from './stage';

const node = (name: string, state: SceneNode['state'] = 'added'): SceneNode => ({
  key: `function a.ts ${name}`,
  name,
  qualified: name,
  kind: 'function',
  file: 'a.ts',
  line: 1,
  state,
});
const scene = (nodes: SceneNode[], links: Scene['links'] = []): Scene => ({
  v: 1,
  id: '1',
  at: 1,
  files: [{ path: 'a.ts', status: 'changed' }],
  nodes,
  links,
  affected: [],
  writing: [],
  omitted: 0,
});

describe('narration', () => {
  it('marks uncertain relations and groups many small additions', () => {
    const a = node('a');
    const b = node('b', 'context');
    const text = narrate(scene([a, b], [{ from: a.key, to: b.key, kind: 'CALLS', state: 'added', uncertain: true }])).map((x) => x.text);
    expect(text).toContain('New function a. It probably calls b.');
    const many = narrate(scene(['a', 'b', 'c', 'd', 'e'].map((n) => node(n))));
    expect(many.map((x) => x.text)).toContain('5 new functions: a, b, c, d and e.');
  });
});

describe('rewiring', () => {
  it('keeps "probably" when only some of the new relations are uncertain', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((n) => node(n, 'context')) as [SceneNode, SceneNode, SceneNode, SceneNode];
    const link = (to: SceneNode, state: 'added' | 'removed', uncertain = false) => ({ from: a.key, to: to.key, kind: 'CALLS' as const, state, uncertain });
    const text = narrate(scene([a, b, c, d], [link(b, 'added'), link(c, 'added', true), link(d, 'removed')])).map((x) => x.text);
    expect(text).toContain('a now calls b and probably calls c, and no longer calls d.');
  });
});

describe('stage', () => {
  it('places a caller left of what it calls and caps the boxes', () => {
    const a = node('a');
    const b = node('b');
    const s = scene([a, b], [{ from: a.key, to: b.key, kind: 'CALLS', state: 'added', uncertain: false }]);
    const [first, second] = layout(s, [a.key, b.key]).boxes;
    expect(first!.x).toBeLessThan(second!.x);
    const big = scene(Array.from({ length: MAX_BOXES + 3 }, (_, i) => node(`f${i}`)));
    expect(playScene(big).beats[0]!.stage).toMatchObject({ hidden: 3 });
  });
});

describe('recording', () => {
  const s = scene([node('a')]);

  it('round-trips and skips a truncated line', () => {
    const parsed = parseRecording(`${headerLine(5)}${sceneLine(s)}${sceneLine(s).slice(0, 20)}`);
    expect(parsed).toEqual({ header: { pairsRecording: 1, startedAt: 5 }, scenes: [s], skipped: 1 });
  });

  it('never writes a node\'s edit, so no source code reaches the file', () => {
    const edit = { facts: ['It now returns early.'], code: [{ sign: '+' as const, text: 'if (secretToken) return;' }], effect: 'behaviour' as const };
    const withEdit = scene([{ ...node('a', 'changed'), edit }]);
    const line = sceneLine(withEdit);
    expect(line).not.toContain('"edit"');
    expect(line).not.toContain('secretToken');
    expect(line).not.toContain('returns early');
    const [back] = (parseRecording(`${headerLine(1)}${line}`) as { scenes: Scene[] }).scenes;
    expect(back!.nodes[0]).not.toHaveProperty('edit');
  });

  it('refuses other files and newer versions', () => {
    expect(parseRecording('hello')).toHaveProperty('error');
    expect(parseRecording('{"pairsRecording":2}')).toHaveProperty('error');
  });

  it('drops the oldest first and never the current one', () => {
    const files = [1, 2, 3].map((n) => ({ name: recordingName(n), size: 10 }));
    expect(planRetention(files, 20)).toEqual([files[0]!.name]);
    expect(planRetention(files, 5, files[0]!.name)).toEqual([files[1]!.name, files[2]!.name]);
  });
});

describe('player page', () => {
  it('ships a script that parses, under a nonce policy, without innerHTML', () => {
    const html = playerHtml('abc', 'vscode-resource:');
    expect(html).toContain("script-src 'nonce-abc'");
    const script = /<script nonce="abc">([\s\S]*)<\/script>/.exec(html)![1]!;
    expect(() => new vm.Script(script)).not.toThrow();
    expect(script).not.toContain('innerHTML');
  });

  it('has a keyboard-accessible splitter between the list and the diagram', () => {
    const html = playerHtml('abc', 'vscode-resource:');
    expect(html).toMatch(/<div id="split" role="separator" aria-orientation="horizontal"[^>]*tabindex="0"/);
    expect(html.indexOf('id="summary"')).toBeLessThan(html.indexOf('id="split"'));
    expect(html.indexOf('id="split"')).toBeLessThan(html.indexOf('<main>'));
  });
});
