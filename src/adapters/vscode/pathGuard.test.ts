import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isInsideRoot } from './pathGuard';

describe('isInsideRoot', () => {
  const root = path.resolve('/ws/root');
  it('accepts files, including ones named ..foo', () => {
    expect(isInsideRoot(root, path.join(root, 'a/b.ts'))).toBe(true);
    expect(isInsideRoot(root, path.join(root, '..foo'))).toBe(true);
  });
  it('rejects the root and escapes', () => {
    expect(isInsideRoot(root, root)).toBe(false);
    expect(isInsideRoot(root, path.resolve(root, '..'))).toBe(false);
    expect(isInsideRoot(root, path.resolve(root, '../x'))).toBe(false);
  });
});
