/**
 * Real-extraction coverage for extractor logic too structural to unit-test
 * against hand-built RawRefs — tree-sitter capture shapes, CST walks. Uses
 * the real parse → extract → store pipeline via indexProject.
 */

import { describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';

describe('tsReceiverDeclaredType (Step 2.3)', () => {
  it('resolves a method call through a typed parameter to that type’s own member', async () => {
    const { store } = await indexProject({
      'src/widget.ts': `export class Widget {\n  render(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  render(): void {}\n}\n`,
      'src/app.ts': `import { Widget } from './widget';\nexport function run(w: Widget): void {\n  w.render();\n}\n`,
    });
    const rows = await store.query(
      `SELECT b.qualified AS dst, e.confidence AS conf FROM Edge e
       JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind = 'CALLS' AND a.qualified = 'run'`
    );
    expect(rows.map((r) => String(r.dst))).toEqual(['Widget.render']);
    expect(String(rows[0]!.conf)).toBe('resolved');
  });

  it('resolves a method call through a typed const to that type’s own member', async () => {
    const { store } = await indexProject({
      'src/widget.ts': `export class Widget {\n  render(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  render(): void {}\n}\n`,
      'src/app.ts': `import { Widget } from './widget';\nexport function run(): void {\n  const w: Widget = new Widget();\n  w.render();\n}\n`,
    });
    const rows = await store.query(
      `SELECT b.qualified AS dst, e.confidence AS conf FROM Edge e
       JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind = 'CALLS' AND a.qualified = 'run'`
    );
    // `new Widget()` is a CALLS edge to the class itself, alongside the member call.
    expect(rows.map((r) => String(r.dst)).sort()).toEqual(['Widget', 'Widget.render']);
    expect(rows.every((r) => String(r.conf) === 'resolved')).toBe(true);
  });

  it('falls back to the fuzzy-capped ladder for an untyped receiver', async () => {
    const { store } = await indexProject({
      'src/widget.ts': `export class Widget {\n  render(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  render(): void {}\n}\n`,
      'src/app.ts': `export function run(w): void {\n  w.render();\n}\n`,
    });
    const rows = await store.query(
      `SELECT e.confidence AS conf FROM Edge e JOIN Symbol a ON a.id = e.src WHERE e.kind = 'CALLS' AND a.qualified = 'run'`
    );
    expect(String(rows[0]!.conf)).toBe('fuzzy');
  });

  it('resolves a method call through a `new Foo()` local, without a written type annotation', async () => {
    const { store } = await indexProject({
      'src/widget.ts': `export class Widget {\n  render(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  render(): void {}\n}\n`,
      'src/app.ts': `import { Widget } from './widget';\nexport function run(): void {\n  const w = new Widget();\n  w.render();\n}\n`,
    });
    const rows = await store.query(
      `SELECT b.qualified AS dst, e.confidence AS conf FROM Edge e
       JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind = 'CALLS' AND a.qualified = 'run'`
    );
    // `new Widget()` is a CALLS edge to the class itself, alongside the member call.
    expect(rows.map((r) => String(r.dst)).sort()).toEqual(['Widget', 'Widget.render']);
    expect(rows.every((r) => String(r.conf) === 'resolved')).toBe(true);
  });

  it('resolves a method call through a typed class field', async () => {
    const { store } = await indexProject({
      'src/widget.ts': `export class Widget {\n  render(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  render(): void {}\n}\n`,
      'src/app.ts':
        `import { Widget } from './widget';\n` +
        `export class App {\n  w: Widget;\n  run(): void {\n    this.w.render();\n  }\n}\n`,
    });
    const rows = await store.query(
      `SELECT b.qualified AS dst, e.confidence AS conf FROM Edge e
       JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind = 'CALLS' AND a.qualified = 'App.run'`
    );
    expect(rows.map((r) => String(r.dst))).toEqual(['Widget.render']);
    expect(String(rows[0]!.conf)).toBe('resolved');
  });

  it('resolves a method call through a constructor parameter property', async () => {
    const { store } = await indexProject({
      'src/widget.ts': `export class Widget {\n  render(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  render(): void {}\n}\n`,
      'src/app.ts':
        `import { Widget } from './widget';\n` +
        `export class App {\n  constructor(private w: Widget) {}\n  run(): void {\n    this.w.render();\n  }\n}\n`,
    });
    const rows = await store.query(
      `SELECT b.qualified AS dst, e.confidence AS conf FROM Edge e
       JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind = 'CALLS' AND a.qualified = 'App.run'`
    );
    expect(rows.map((r) => String(r.dst))).toEqual(['Widget.render']);
    expect(String(rows[0]!.conf)).toBe('resolved');
  });

  it('resolves a method call through an interface-typed receiver to the interface’s own member', async () => {
    const { store } = await indexProject({
      'src/store.ts': `export interface Store {\n  fetch(): void;\n}\n`,
      'src/other.ts': `export class OtherThing {\n  fetch(): void {}\n}\n`,
      'src/app.ts': `import { Store } from './store';\nexport function run(s: Store): void {\n  s.fetch();\n}\n`,
    });
    const rows = await store.query(
      `SELECT b.qualified AS dst, e.confidence AS conf FROM Edge e
       JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind = 'CALLS' AND a.qualified = 'run'`
    );
    expect(rows.map((r) => String(r.dst))).toEqual(['Store.fetch']);
    expect(String(rows[0]!.conf)).toBe('resolved');
  });

  it('resolves a method called through a static-factory receiver (`ClassName.staticMethod()`)', async () => {
    const { store } = await indexProject({
      'src/db.ts': `export class Db {\n  static async open(): Promise<Db> {\n    return new Db();\n  }\n  run(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  run(): void {}\n}\n`,
      'src/app.ts': `import { Db } from './db';\nexport async function main(): Promise<void> {\n  const db = await Db.open();\n  db.run();\n}\n`,
    });
    const rows = await store.query(
      `SELECT b.qualified AS dst, e.confidence AS conf FROM Edge e
       JOIN Symbol a ON a.id = e.src JOIN Symbol b ON b.id = e.dst
       WHERE e.kind = 'CALLS' AND a.qualified = 'main' AND b.qualified = 'Db.run'`
    );
    expect(rows.map((r) => String(r.dst))).toEqual(['Db.run']);
    expect(String(rows[0]!.conf)).toBe('resolved');
  });

  // Negative test: a union-typed receiver has no single pinned-down type, so
  // the extractor must not emit ANY receiverType for it — the call falls all
  // the way to the ordinary bare-name ladder and stays capped at fuzzy (two
  // same-named methods exist workspace-wide, so nothing else saves it).
  it('leaves a union-typed receiver capped at fuzzy rather than guessing one arm', async () => {
    const { store } = await indexProject({
      'src/widget.ts': `export class Widget {\n  render(): void {}\n}\n`,
      'src/other.ts': `export class OtherThing {\n  render(): void {}\n}\n`,
      'src/app.ts':
        `import { Widget } from './widget';\nimport { OtherThing } from './other';\n` +
        `export function run(w: Widget | OtherThing): void {\n  w.render();\n}\n`,
    });
    const rows = await store.query(
      `SELECT e.confidence AS conf FROM Edge e JOIN Symbol a ON a.id = e.src WHERE e.kind = 'CALLS' AND a.qualified = 'run'`
    );
    expect(String(rows[0]!.conf)).toBe('fuzzy');
  });
});
