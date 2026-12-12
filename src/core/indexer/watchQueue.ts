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

export interface WatchQueueOptions {
  /**
   * Receives flush-level failures that no per-path or sink hook handled: a
   * throwing onFlushStart, a throwing sink.onError, onFlushed without an
   * onFlushError, and anything else that would otherwise be lost. Per-path
   * errors still go to sink.onError. Default: console.error with a
   * "[pairs] watch flush failed:" prefix. A throw from this callback falls
   * back to the default.
   */
  onError?(err: Error): void;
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
    private readonly debounceMs = 150,
    private readonly options: WatchQueueOptions = {}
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

  /**
   * Stops accepting events, cancels the debounce timer, indexes whatever is
   * still pending, and resolves once the flush chain (including any flush
   * already in flight) has settled. Idempotent.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.enqueueFlush(); // no-op when nothing is pending
    await this.flushChain;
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
      } catch (err) {
        // Observers must never block indexing, but their failure is still reported.
        this.report(err);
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
          try {
            if (this.sink.onError) this.sink.onError(path, err as Error);
            // No sink handler: the per-path failure must still surface
            // somewhere — silent drops would defeat the queue's contract.
            else this.report(err);
          } catch (hookErr) {
            this.report(hookErr);
          }
        }
      }
      if (changed.length || removed.length) {
        try {
          await this.sink.onFlushed?.(changed, removed);
        } catch (err) {
          if (!this.sink.onFlushError) {
            this.report(err);
          } else {
            try {
              this.sink.onFlushError(err as Error);
            } catch (hookErr) {
              this.report(hookErr);
            }
          }
        }
      }
    }).catch((err: unknown) => {
      // The chain must never reject (later flushes depend on it), but nothing is silently dropped.
      this.report(err);
    });
  }

  /** Routes a flush-level failure to options.onError (or the console default). */
  private report(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err));
    try {
      if (this.options.onError) {
        this.options.onError(e);
        return;
      }
    } catch {
      /* fall through to the default */
    }
    console.error('[pairs] watch flush failed:', e);
  }
}
