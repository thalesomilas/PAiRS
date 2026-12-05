// The demo workspace the README GIFs are filmed on: a small TypeScript shop
// with real design patterns, a few anti-patterns, an import cycle and a git
// history, so the project map has something to say. Plain Node, no vscode.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ORDER_METHODS = Array.from({ length: 32 }, (_, i) => `  step${i + 1}(order: Order): void {\n    this.audit.push(order.id + ':${i + 1}');\n  }\n`).join('\n');
const LONG_BODY = Array.from({ length: 84 }, (_, i) => `  total += lines[${i % 4}]?.price ?? 0; // rule ${i + 1}`).join('\n');

const files = {
  'src/config/settings.ts': `/** One shared configuration. */
export class Settings {
  private static instance: Settings;
  private constructor(readonly currency: string) {}
  static getInstance(): Settings {
    return (Settings.instance ??= new Settings('EUR'));
  }
}
`,
  'src/store/order.ts': `import { Settings } from '../config/settings';
import { OrderManager } from '../billing/orderManager';

export interface Order {
  id: string;
  total: number;
}

/** Keeps orders in memory. */
export class OrderStore {
  private orders = new Map<string, Order>();
  save(order: Order): void {
    this.orders.set(order.id, order);
  }
  find(id: string): Order | undefined {
    return this.orders.get(id);
  }
  currency(): string {
    return Settings.getInstance().currency;
  }
  reprocess(m: OrderManager): void {
    for (const o of this.orders.values()) m.step1(o);
  }
}
`,
  'src/billing/pricing.ts': `export interface PricingRule {
  apply(total: number): number;
}

export class NoDiscount implements PricingRule {
  apply(total: number): number {
    return total;
  }
}

export class SummerSale implements PricingRule {
  apply(total: number): number {
    return total * 0.8;
  }
}

/** Prices a cart with a swappable rule. */
export class PriceCalculator {
  constructor(private rule: PricingRule) {}
  price(total: number): number {
    return this.rule.apply(total);
  }
}

export function sumLines(lines: { price: number }[]): number {
  let total = 0;
${LONG_BODY}
  return total;
}
`,
  'src/billing/orderManager.ts': `import { Order, OrderStore } from '../store/order';

/** Does everything about an order. */
export class OrderManager {
  audit: string[] = [];
  constructor(private store: OrderStore) {}
${ORDER_METHODS}}
`,
  'src/notify/events.ts': `export interface Listener {
  onEvent(name: string): void;
}

/** Tells listeners what happened. */
export class EventBus {
  private listeners: Listener[] = [];
  subscribe(l: Listener): void {
    this.listeners.push(l);
  }
  emit(name: string): void {
    for (const l of this.listeners) l.onEvent(name);
  }
}

export class EmailListener implements Listener {
  onEvent(name: string): void {
    console.log('mail', name);
  }
}
`,
  'src/api/checkout.ts': `import { PriceCalculator, SummerSale, sumLines } from '../billing/pricing';
import { OrderStore } from '../store/order';
import { EventBus } from '../notify/events';

const bus = new EventBus();
const store = new OrderStore();

export function checkout(id: string, lines: { price: number }[]): number {
  const total = new PriceCalculator(new SummerSale()).price(sumLines(lines));
  store.save({ id, total });
  bus.emit('checkout');
  return total;
}
`,
  'src/api/checkout.test.ts': `import { checkout } from './checkout';

test('checkout prices a cart', () => {
  expect(checkout('a', [{ price: 10 }])).toBe(8);
});
`,
};

function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

/** Writes the project and a git history in which billing changes most. */
exports.create = (root) => {
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
  fs.mkdirSync(root, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'demo@example.com');
  git('config', 'user.name', 'Demo');
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  git('add', '-A');
  git('commit', '-qm', 'Shop');
  const hot = ['src/billing/orderManager.ts', 'src/billing/pricing.ts', 'src/store/order.ts'];
  for (let i = 0; i < 14; i++) {
    const rel = hot[i % 3 === 2 && i % 2 ? 2 : i % 2];
    fs.appendFileSync(path.join(root, rel), `// tweak ${i}\n`);
    git('commit', '-qam', `Tweak ${i}`);
  }
};
