import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexProject } from '../../test/indexProject';
import type { SqliteCodeStore } from '../../store/graph/sqliteCodeStore';
import { createExecutors } from '../tools/executors';
import { codeToolSchemas } from '../tools/tools';
import { classDiagram, mermaidType, parameterProperties, renderClassDiagram, type ClassDiagramOptions } from './classDiagram';

const FILES = {
  'src/parts.ts': [
    'export class Engine {}',
    'export class Wheel {}',
    'export class Logger {}',
    'export class Dup {}',
    'export enum Color { Red = 1, Green }',
    'export interface Drivable {',
    '  speed: number; // km/h',
    '  meta?: { owner: string };',
    '  drive(distance: number): void;',
    '}',
    '',
  ].join('\n'),
  'src/other.ts': 'export class Dup {}\n',
  'src/car.ts': [
    "import { Engine, Wheel, Logger, Drivable, Color } from './parts';",
    'export class Vehicle {}',
    'export class Car extends Vehicle implements Drivable {',
    '  private engine: Engine;',
    '  wheels: Wheel[] = [];',
    '  color: Color;',
    '  dup: Dup;',
    '  speed = 0;',
    '  constructor(private readonly logger: Logger, plain: Wheel) {',
    '    super();',
    '    this.engine = new Engine();',
    '  }',
    '  drive(distance: number): void {}',
    '}',
    '',
  ].join('\n'),
  'j/Cache.java': ['public class Cache {', '  private String $cache;', '  private int cache2;', '}', ''].join('\n'),
  'rs/lib.rs': [
    'pub trait Shape { fn area(&self) -> u32; }',
    'pub struct Point { pub x: u32 }',
    'pub struct Poly { points: Vec<Point> }',
    'impl Shape for Poly { fn area(&self) -> u32 { 0 } }',
    '',
  ].join('\n'),
};

describe('classDiagram', () => {
  let store: SqliteCodeStore;
  let root: string;
  const read = (p: string): string | null => fs.readFileSync(path.join(root, p), 'utf8');
  const draw = async (opts: ClassDiagramOptions): Promise<string> => {
    const res = await classDiagram(store, opts, read);
    if ('error' in res) throw new Error(res.error);
    return renderClassDiagram(res);
  };
  beforeAll(async () => {
    ({ store, root } = await indexProject(FILES));
  });
  afterAll(() => store.dispose());

  it('reads the declared type of a field whose name contains $', async () => {
    const out = await draw({ path: 'j' });
    expect(out).toMatch(/String\s+\$?cache|\$cache\s*:\s*String|String \$cache/);
    expect(out).not.toContain('private');
  });

  it('draws inheritance and realization', async () => {
    const out = await draw({ path: 'src' });
    expect(out.startsWith('classDiagram\n')).toBe(true);
    expect(out).toContain('Vehicle <|-- Car');
    expect(out).toContain('Drivable <|.. Car');
  });

  it('classifies has-a relations from field types', async () => {
    const out = await draw({ path: 'src' });
    expect(out).toContain('Car *-- Engine : engine');
    expect(out).toContain('Car o-- "*" Wheel : wheels');
    expect(out).toContain('Car --> Color : color');
    expect(out).toContain('Car --> Logger : logger');
  });

  it('lists fields, parameter properties, interface members and enum values', async () => {
    const out = await draw({ path: 'src' });
    expect(out).toContain('    -Engine engine');
    expect(out).toContain('    -Logger logger');
    expect(out).not.toContain('Wheel plain');
    expect(out).toContain('+drive(distance) void');
    expect(out).toContain('<<interface>>\n    +number speed\n    +object meta\n    +drive(distance) void');
    expect(out).toContain('<<enum>>\n    Red\n    Green');
  });

  it('leaves ambiguous type names unlinked, even when the path filter hides one', async () => {
    const out = await draw({ path: 'src/car.ts' });
    expect(out).toContain('+Dup dup');
    expect(await draw({ path: 'src' })).not.toMatch(/Car \S+ Dup/);
  });

  it('centres on a named type and honours depth and limit', async () => {
    const near = await draw({ name: 'Engine' });
    expect(near).toContain('class Car');
    expect(near).not.toContain('class Wheel');
    expect(await draw({ name: 'Engine', depth: 2 })).toContain('class Wheel');
    const capped = await classDiagram(store, { name: 'Car', limit: 2 }, read);
    expect('error' in capped ? -1 : capped.types.length).toBe(2);
    expect('error' in capped ? 0 : capped.omitted).toBeGreaterThan(0);
  });

  it('reports ambiguous and unknown names', async () => {
    expect(await classDiagram(store, { name: 'Dup' }, read)).toMatchObject({ error: 'ambiguous' });
    expect(await classDiagram(store, { name: 'Nope' }, read)).toMatchObject({ error: 'not_found' });
  });

  it('works without readSource, from the index alone', async () => {
    const res = await classDiagram(store, { path: 'src' });
    expect('error' in res ? '' : renderClassDiagram(res)).toContain('Car *-- Engine : engine');
  });

  it('reads Rust struct fields, impl methods and trait impls', async () => {
    const out = await draw({ path: 'rs' });
    expect(out).toContain('Shape <|.. Poly');
    expect(out).toContain('Poly o-- "*" Point : points');
    expect(out).toContain('-Vec~Point~ points');
    expect(out).toContain('+area() u32');
  });

  it('is exposed as a tool with a truncation note', async () => {
    const x = createExecutors({ store, root, readSource: read });
    const out = await x.class_diagram(codeToolSchemas.class_diagram.input.parse({ path: 'src', limit: 3 }));
    expect(out).toMatch(/\n%% … \+\d+ more \(pass limit=\d+\)$/);
  });
});

describe('classDiagram text helpers', () => {
  it('parses parameter properties from a constructor signature', () => {
    const props = parameterProperties(
      '(\n  private readonly a: Map<string, Foo>, // note, with comma\n  @Inject() protected b?: (x: number) => void = noop,\n  c: string,\n  public d = new Bar()\n)'
    );
    expect(props.map((p) => [p.visibility, p.name, p.type])).toEqual([
      ['-', 'a', 'Map<string, Foo>'],
      ['#', 'b', '(x: number) => void'],
      ['+', 'd', 'Bar'],
    ]);
  });

  it('sanitizes types for Mermaid', () => {
    expect(mermaidType('Map<string, Array<Foo>>')).toBe('Map~string, Array~Foo~~');
    expect(mermaidType('{ a: { b: string } }')).toBe('object');
    expect(mermaidType('(x: A) => B')).toBe('Function');
    expect(mermaidType('std::vec::Vec<u8>')).toBe('std.vec.Vec~u8~');
    expect(mermaidType("Promise<import('./types').Stats>")).toBe('Promise~Stats~');
  });
});
