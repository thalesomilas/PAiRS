// Live Changes while an assistant edits the shop: each save becomes a scene,
// a design-pattern shift is called out, and when the agent goes quiet the
// panel turns to the "Whole picture" of the session.
const fs = require('node:fs');
const path = require('node:path');
const { sleep, root, signal, run, type, start, vscode } = require('./common');

const REFUNDS = `import { OrderStore } from '../store/order';
import { EventBus } from '../notify/events';

/** Decides how much of an order goes back. */
export interface RefundPolicy {
  amount(total: number): number;
}

export class FullRefund implements RefundPolicy {
  amount(total: number): number {
    return total;
  }
}

export class StoreCredit implements RefundPolicy {
  amount(total: number): number {
    return total * 1.1;
  }
}

/** Refunds orders with a swappable policy. */
export class RefundService {
  constructor(private policy: RefundPolicy, private bus: EventBus) {}
  refund(id: string): number {
    const order = OrderStore.getInstance().find(id);
    const back = this.policy.amount(order?.total ?? 0);
    this.bus.emit('refund');
    return back;
  }
}
`;

const SINGLETON = `  private static instance: OrderStore;
  static getInstance(): OrderStore {
    return (OrderStore.instance ??= new OrderStore());
  }
`;

exports.run = async () => {
  await start();
  const order = path.join(root(), 'src/store/order.ts');
  await vscode.window.showTextDocument(vscode.Uri.file(order), { viewColumn: vscode.ViewColumn.One, preview: false });
  await run('pairs.openLiveView');
  await sleep(3000);
  await run('notifications.clearAll');
  await sleep(500);
  signal('start');
  await sleep(2000);
  // OrderStore becomes a singleton: a design-pattern shift.
  const text = fs.readFileSync(order, 'utf8');
  const at = text.indexOf('  save(order');
  await type('src/store/order.ts', text.slice(0, at) + SINGLETON + text.slice(at), { from: at });
  await sleep(6000);
  await type('src/billing/refunds.ts', REFUNDS);
  await sleep(6000);
  const co = fs.readFileSync(path.join(root(), 'src/api/checkout.ts'), 'utf8');
  await type('src/api/checkout.ts', co.replace('const store = new OrderStore();', 'const store = OrderStore.getInstance();'), { from: co.indexOf('const store') });
  // Quiet now: the session closes into the whole picture.
  await sleep(22_000);
  signal('stop');
  await sleep(1500);
};
