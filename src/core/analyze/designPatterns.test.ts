import { describe, expect, it } from 'vitest';
import { detectPatterns, type PatternInput } from './designPatterns';
import type { DiagramMember, DiagramRelation } from './classDiagram';
import type { SymbolRecord } from '../indexer/types';

let next = 1;
const sym = (name: string, kind: SymbolRecord['kind'] = 'class'): SymbolRecord =>
  ({ id: next++, name, qualified: name, kind, file: 'a.ts', startLine: 1, endLine: 2, lang: 'typescript' }) as SymbolRecord;
const m = (name: string, type: string | null = null, visibility: DiagramMember['visibility'] = '+'): DiagramMember => ({ kind: 'method', name, type, params: [], visibility });
const f = (name: string, type: string | null, visibility: DiagramMember['visibility'] = '-'): DiagramMember => ({ kind: 'field', name, type, visibility });
const t = (s: SymbolRecord, members: DiagramMember[] = [], stereotype: string | null = null): PatternInput => ({ symbol: s, members, stereotype });
const rel = (kind: DiagramRelation['kind'], from: SymbolRecord, to: SymbolRecord, labels: string[] = [], many = false): DiagramRelation => ({ kind, fromId: from.id, toId: to.id, labels, many, fuzzy: false });
const names = (r: Map<number, { pattern: string }[]>, s: SymbolRecord): string[] => (r.get(s.id) ?? []).map((h) => h.pattern);

describe('detectPatterns', () => {
  it('finds a singleton, a builder and a factory', () => {
    const cfg = sym('Config');
    const b = sym('ReqBuilder');
    const shape = sym('Shape', 'interface');
    const sq = sym('Square');
    const fac = sym('Shapes');
    const r = detectPatterns(
      [
        t(cfg, [m('constructor', null, '-'), f('instance', 'Config'), m('getInstance', 'Config')]),
        t(b, [m('url', 'ReqBuilder'), m('header', 'ReqBuilder'), m('build', 'Request')]),
        t(shape, [], 'interface'),
        t(sq),
        t(fac, [m('createShape', 'Shape')]),
      ],
      [rel('implements', sq, shape)]
    );
    expect(names(r, cfg)).toEqual(['Singleton']);
    expect(names(r, b)).toEqual(['Builder']);
    expect(names(r, fac)).toEqual(['Factory']);
    expect(r.has(sq.id)).toBe(false);
  });

  it('tells strategy, decorator and composite apart, and finds observers', () => {
    const pay = sym('Payment', 'interface');
    const card = sym('Card');
    const cash = sym('Cash');
    const shop = sym('Checkout');
    const logged = sym('LoggedPayment');
    const group = sym('PaymentGroup');
    const bus = sym('Bus');
    const r = detectPatterns(
      [
        t(pay, [], 'interface'), t(card), t(cash),
        t(shop, [f('payment', 'Payment'), m('pay')]),
        t(logged, [f('inner', 'Payment')]),
        t(group, [f('parts', 'Payment[]')]),
        t(bus, [f('listeners', 'Listener[]'), m('subscribe'), m('emit')]),
      ],
      [
        rel('implements', card, pay), rel('implements', cash, pay), rel('implements', logged, pay), rel('implements', group, pay),
        rel('association', shop, pay, ['payment']),
        rel('association', logged, pay, ['inner']),
        rel('aggregation', group, pay, ['parts'], true),
      ]
    );
    expect(names(r, shop)).toEqual(['Strategy']);
    expect(names(r, logged)).toEqual(['Decorator']);
    expect(names(r, group)).toEqual(['Composite']);
    expect(names(r, bus)).toEqual(['Observer']);
  });

  it('stays quiet on a plain class', () => {
    const p = sym('Point');
    expect(detectPatterns([t(p, [f('x', 'number', '+'), m('length', 'number')])], []).size).toBe(0);
  });
});

describe('detectPatterns regex safety', () => {
  it('treats metacharacters in type names literally', () => {
    const c = sym('Config');
    const odd = sym('Co.fig');
    const r = detectPatterns([t(c, [m('getInstance', 'Co.fig')]), t(odd)], []);
    // "Co.fig" must not match "Config" through an unescaped dot
    expect(names(r, c)).not.toContain('Singleton');
  });
});
