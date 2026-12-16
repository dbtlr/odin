import { configuredMemory, consolidate, markdownMemory, profileModel } from '@odin/core';
import type { OdinConfig, ThreadStore, MemoryProvider } from '@odin/core';
import { Clock, Effect, Schedule } from 'effect';
import type { Scope } from 'effect';
import { readSettings } from './settings-store.ts';

/** Start maintenance in the server's scope. Chat never waits for a profile refresh. */
export function openMemory(
  config: OdinConfig,
  file: string,
  store: typeof ThreadStore.Service,
  agentId: string,
): Effect.Effect<MemoryProvider | undefined, never, Scope.Scope> {
  return Effect.gen(function* () {
    const { settings, warning } = configuredMemory(config);
    if (warning) {
      console.error(warning);
    }
    if (!settings) {
      return undefined;
    }
    const memory = markdownMemory(file, agentId);
    const check = Effect.gen(function* () {
      const selection = settings.model ?? (yield* readSettings(store)).model;
      yield* consolidate({
        memory,
        store,
        model: profileModel(config, selection, process.env),
        now: new Date(yield* Clock.currentTimeMillis),
      });
    }).pipe(
      Effect.catchCause(() =>
        Effect.sync(() =>
          console.error(
            'Could not check the memory profile. Check the Thread store and memory directory.',
          ),
        ),
      ),
    );
    yield* Effect.forkScoped(Effect.repeat(check, Schedule.spaced('1 hour')));
    return memory;
  });
}
