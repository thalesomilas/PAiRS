/**
 * Debounced incremental-index queue. Pure core (R10): no fs, no
 * vscode — an adapter feeds it raw change/delete events (from fs.watch or
 * VS Code's FileSystemWatcher) and it coalesces bursts (editor saves fire
 * 2–4 events per file) into one indexFile/removeFile per settled file.
 *
 * Ordering: events for the SAME path collapse to the latest kind (a change
 * followed by a delete is just a delete). Distinct paths flush together after
 * `debounceMs` of quiet. Flushes chain behind each other — combined with the
 * indexer's own opChain this keeps the single-writer invariant.
 */

export interface WatchSink {
  /** Called before any path of a flush is touched. A failure is ignored. */
  onFlushStart?(changed: string[], removed: string[]): void | Promise<void>;
  indexFile(path: string): Promise<unknown>;
  removeFile(path: string): Promise<unknown>;
  /** Called once per flush after all files settled (drive rule re-check / UI refresh). */
  onFlushed?(changed: string[], removed: string[]): void | Promise<void>;
  onError?(path: string, err: Error): void;
  /** onFlushed threw (e.g. SQLITE_BUSY in checkpoint); later flushes still run. */
  onFlushError?(err: Error): void;
}

export class WatchQueue {
  private pending = new Map<string, 'change' | 'delete'>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** When the current burst began; caps debounce so a chatty writer can't starve flushes. */
  private burstStart = 0;
  private static readonly MAX_WAIT_MS = 2000;
  private flushChain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly sink: WatchSink,
    private readonly debounceMs = 150
  ) {}

  /** File created or modified. */
  changed(path: string): void {
    if (this.disposed) return;
    this.pending.set(path, 'change');
    this.arm();
  }

  /** File deleted (or renamed away). */
  deleted(path: string): void {
    if (this.disposed) return;
    this.pending.set(path, 'delete');
    this.arm();
  }

  /** Resolves when every event enqueued so far has been fully processed. */
  async settle(): Promise<void> {
    while (this.pending.size > 0 || this.timer !== null) {
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
        this.enqueueFlush();
      }
      await this.flushChain;
    }
    await this.flushChain;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }

  private arm(): void {
    const now = Date.now();
    if (this.timer === null) this.burstStart = now;
    else clearTimeout(this.timer);
    const delay = Math.max(0, Math.min(this.debounceMs, this.burstStart + WatchQueue.MAX_WAIT_MS - now));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.enqueueFlush();
    }, delay);
  }

  private enqueueFlush(): void {
    const batch = new Map(this.pending);
    this.pending.clear();
    if (batch.size === 0) return;
    this.flushChain = this.flushChain.then(async () => {
      const changed: string[] = [];
      const removed: string[] = [];
      try {
        const of = (k: 'change' | 'delete'): string[] => [...batch].filter(([, v]) => v === k).map(([p]) => p);
        await this.sink.onFlushStart?.(of('change'), of('delete'));
      } catch {
        /* observers must never block indexing */
      }
      for (const [path, kind] of batch) {
        try {
          if (kind === 'delete') {
            await this.sink.removeFile(path);
            removed.push(path);
          } else {
            await this.sink.indexFile(path);
            changed.push(path);
          }
        } catch (err) {
          this.sink.onError?.(path, err as Error);
        }
      }
      if (changed.length || removed.length) {
        try {
          await this.sink.onFlushed?.(changed, removed);
        } catch (err) {
          try {
            this.sink.onFlushError?.(err as Error);
          } catch {
            /* a reporting failure must not break the chain either */
          }
        }
      }
    }).catch(() => {
      /* the chain must never reject — later flushes depend on it */
    });
  }
}
