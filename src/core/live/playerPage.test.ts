import { describe, expect, it } from 'vitest';
import type { Scene, SceneNode } from './capture';
import { digest } from './rank';
import { playItem } from './stage';

const fn = (name: string, extra: Partial<SceneNode> = {}): SceneNode => ({
  key: `function a.ts ${name}`,
  name,
  qualified: name,
  kind: 'function',
  file: 'a.ts',
  line: 1,
  state: 'added',
  exported: true,
  ...extra,
});
const net = (nodes: SceneNode[]): Scene => ({ v: 1, id: 'net-reviewed', at: 1, files: [{ path: 'a.ts', status: 'changed' }], nodes, links: [], affected: [], writing: [], omitted: 0 });

describe('the first sentence of a picked item', () => {
  it('says what the item is for, from its comment', () => {
    const scene = net([fn('loadConfig', { doc: 'Reads the settings file.' })]);
    expect(playItem(scene, digest(scene)[0]!).beats[0]).toMatchObject({ quote: 'Reads the settings file.' });
  });

  it('says nothing about purpose when there is none', () => {
    const scene = net([fn('loadConfig')]);
    expect(playItem(scene, digest(scene)[0]!).beats[0]!.quote).toBeUndefined();
  });
});
