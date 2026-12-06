import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { routeToFolder } from './folderRouting';

const A = { name: 'api', root: path.resolve('/w/api') };
const B = { name: 'web', root: path.resolve('/w/web') };
const onlyInB = (abs: string): boolean => abs === path.join(B.root, 'src/app.ts');

describe('routeToFolder', () => {
  it('uses the only folder without looking at the input', () => {
    expect(routeToFolder([A], { path: '/elsewhere/x.ts' }, () => false)).toEqual({ folder: A, input: { path: '/elsewhere/x.ts' } });
  });

  it('routes an absolute path to its folder, made workspace-relative', () => {
    const r = routeToFolder([A, B], { name: 'f', path: path.join(B.root, 'src', 'app.ts') }, () => false);
    expect(r).toEqual({ folder: B, input: { name: 'f', path: 'src/app.ts' } });
  });

  it('routes a relative path to the folder where it exists', () => {
    expect(routeToFolder([A, B], { path: 'src/app.ts' }, onlyInB).folder).toBe(B);
  });

  it('routes and strips a <folderName>/ prefix, on pathPrefix too', () => {
    expect(routeToFolder([A, B], { pattern: 'x', pathPrefix: 'web/src' }, () => false)).toEqual({ folder: B, input: { pattern: 'x', pathPrefix: 'src' } });
  });

  it('falls back to the first folder', () => {
    expect(routeToFolder([A, B], { name: 'f' }, () => false).folder).toBe(A);
    expect(routeToFolder([A, B], { path: 'nowhere.ts' }, () => false).folder).toBe(A);
  });
});
