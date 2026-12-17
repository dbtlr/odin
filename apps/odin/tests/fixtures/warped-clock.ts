// The test and the Odin server share a fake `Date` that keeps pace with real
// time between advances. Timers of two seconds or more fire when their real
// delay expires or the test advances the clock to their deadline, whichever
// comes first. This lets the test wake the scheduler for its next firing
// while shorter timers in Effect and the HTTP client run on real time.
import { vi } from 'vite-plus/test';

/** The shortest delay the test can advance. */
const heldFromMs = 2000;

const now = () => Date.now();

interface Held {
  readonly due: number;
  readonly run: () => void;
}

export interface WarpedClock {
  /** The warped time now, in milliseconds since the epoch. */
  readonly now: () => number;
  /** Moves the clock forward by `ms` and runs each tracked timer that falls due. */
  readonly advance: (ms: number) => void;
  /** Puts the real clock and timers back. */
  readonly restore: () => void;
}

export function warpClock(): WarpedClock {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  type Handle = ReturnType<typeof realSetTimeout>;
  const held = new Map<Handle, Held>();
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });

  const warpedSetTimeout = (
    callback: (...args: Array<unknown>) => void,
    delay = 0,
    ...args: Array<unknown>
  ): Handle => {
    if (typeof callback !== 'function' || delay < heldFromMs) {
      return realSetTimeout(callback, delay, ...args);
    }
    const run = () => {
      held.delete(handle);
      callback(...args);
    };
    const handle = realSetTimeout(run, delay);
    held.set(handle, { due: now() + delay, run });
    return handle;
  };
  const warpedClearTimeout = (handle: Handle | undefined) => {
    if (handle !== undefined) {
      held.delete(handle);
    }
    realClearTimeout(handle);
  };
  // Replaced by name: these functions do not have the globals' full overloads.
  Reflect.set(globalThis, 'setTimeout', warpedSetTimeout);
  Reflect.set(globalThis, 'clearTimeout', warpedClearTimeout);

  return {
    now,
    advance: (ms) => {
      vi.setSystemTime(now() + ms);
      const at = now();
      for (const [handle, timer] of held) {
        if (timer.due <= at) {
          realClearTimeout(handle);
          timer.run();
        }
      }
    },
    restore: () => {
      Reflect.set(globalThis, 'setTimeout', realSetTimeout);
      Reflect.set(globalThis, 'clearTimeout', realClearTimeout);
      vi.useRealTimers();
    },
  };
}
