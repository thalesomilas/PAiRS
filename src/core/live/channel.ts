/** Groups the flushes of a watch queue into bursts and hands each finished one on. */

import type { ChangeTracker, Scene } from './capture';

/** A burst of saves ends after this much quiet … */
export const QUIET_MS = 1500;
/** … or after this long, so continuous writing is still shown. */
export const MAX_BURST_MS = 10_000;

/** One source's capture, driven by its watch queue. */
export interface LiveChannel {
  seed(): void;
  begin(files: string[]): Promise<void>;
  flushed(): void;
  dispose(): void;
}

export function liveChannel(
  tracker: ChangeTracker,
  on: { scene(scene: Scene): void; settled(): void; error(err: unknown): void; enabled(): boolean },
  quietMs = QUIET_MS
): LiveChannel {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since: number | undefined;
  const quiet = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const finish = (): void => {
    quiet();
    since = undefined;
    void tracker
      .end()
      .then((scene) => {
        if (scene) on.scene(scene);
        // A burst that cancels an earlier one makes no scene but changes the net view.
        on.settled();
      })
      .catch((err: unknown) => on.error(err));
  };
  return {
    seed: () => {
      if (on.enabled()) void tracker.seed().catch((err: unknown) => on.error(err));
    },
    begin: async (files) => {
      if (!on.enabled()) return;
      quiet();
      since ??= Date.now();
      await tracker.begin(files);
    },
    flushed: () => {
      if (since === undefined) return;
      quiet();
      if (Date.now() - since >= MAX_BURST_MS) finish();
      else timer = setTimeout(finish, quietMs);
    },
    dispose: quiet,
  };
}
