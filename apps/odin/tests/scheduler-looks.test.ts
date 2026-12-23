// The server's looks at the Schedules when the store fails for a moment: a
// failure costs the look it happened in, never the scheduler, and a claim that
// keeps failing is tried again every five seconds, not without a pause.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ThreadStore, setUpPolicy, threadStoreLayer } from '@odin/core';
import type { OdinConfig, ScheduleDefinition } from '@odin/core';
import { Context, Effect } from 'effect';
import { TestClock } from 'effect/testing';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { StoreError } from '../../../packages/core/src/thread-store/store.ts';
import { countingTool } from '../../../packages/core/tests/fixtures/scheduler.ts';
import { inForce } from '../../../packages/core/tests/fixtures/store-commands.ts';
import { serverScheduler } from '../src/server/schedules.ts';
import { initializeSettings, readSettings } from '../src/server/settings-store.ts';

type Store = typeof ThreadStore.Service;

const config: OdinConfig = {
  agent: {
    name: 'Odin',
    instructions: 'You are Odin.',
    model: {
      provider: 'openai-compatible',
      baseURL: 'http://127.0.0.1:9/v1',
      model: 'test-model',
      apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
    },
  },
};

const lost = new StoreError({ message: 'The store was briefly unavailable.' });

let directory = '';
let logged: Array<string> = [];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'odin-scheduler-looks-'));
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...parts) => void logged.push(parts.join(' ')));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true });
});

/** A read-only check every 90 minutes, first due at 07:30, that reports to the Thread `shared`. */
const check = (name: string): ScheduleDefinition => ({
  name,
  instructions: '',
  rule: { kind: 'interval', minutes: 90, from: '2027-01-04T06:00:00.000Z' },
  work: { kind: 'action', action: { tool: 'fleet_df', arguments: {} }, report: 'direct' },
  reporting: 'every-result',
  maxActive: 1,
  missed: 'latest',
  destination: 'shared',
  access: { tools: [], history: false, memory: false, ownExecutions: false },
});

/**
 * Waits until `done`, and then a little longer, so the look goes to sleep: the
 * looks and drivers run in the background, in real time.
 */
const settled = (done: Effect.Effect<boolean, StoreError>) =>
  Effect.gen(function* () {
    const until = Date.now() + 10_000;
    while (!(yield* done) && Date.now() < until) {
      yield* Effect.promise(() => sleep(20));
    }
    yield* Effect.promise(() => sleep(150));
  });

/**
 * Runs the server's scheduler from 07:30, when the Schedules `names` are due,
 * on a store with `broken` in place of some of its operations. `program` moves
 * the clock and reads the reports delivered.
 */
function looking<A, E>(
  names: ReadonlyArray<string>,
  broken: (store: Store) => Partial<Store>,
  program: (seen: {
    readonly reports: Effect.Effect<ReadonlyArray<string>, StoreError>;
    readonly pass: (seconds: number) => Effect.Effect<void>;
  }) => Effect.Effect<A, E>,
): Promise<A> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse('2027-01-04T06:00:00.000Z'));
        const store = yield* ThreadStore;
        yield* initializeSettings(store, config);
        yield* setUpPolicy(undefined);
        const { id } = yield* readSettings(store);
        yield* store.execute({ _tag: 'OpenThread', threadId: 'shared', agentName: id });
        for (const name of names) {
          yield* store.execute({
            _tag: 'CreateSchedule',
            scheduleId: name,
            agentName: id,
            definition: check(name),
            active: true,
            at: '2027-01-04T06:00:00.000Z',
          });
        }
        yield* TestClock.setTime(Date.parse('2027-01-04T07:30:00.000Z'));
        const { tool } = countingTool('fleet_df', 'read', () => 'ok');
        yield* serverScheduler({
          bootConfig: config,
          storeContext: Context.make(ThreadStore, { ...store, ...broken(store) }),
          scope: yield* Effect.scope,
          agentName: id,
          connections: {
            tools: Effect.succeed({ tools: [tool], warnings: [] }),
            close: Effect.void,
          },
          memory: undefined,
          inForceOf: () => inForce,
          liveRuns: { register: () => undefined, forget: () => undefined },
          driving: new Map(),
        });
        return yield* program({
          reports: Effect.map(store.threadMessages('shared'), (messages) =>
            messages.flatMap((message) =>
              message.role === 'report' ? [String(message.report?.scheduleId)] : [],
            ),
          ),
          pass: (seconds) => TestClock.adjust(`${seconds} seconds`),
        });
      }).pipe(
        Effect.provide(threadStoreLayer({ file: join(directory, 'odin.db') })),
        Effect.provide(TestClock.layer()),
      ),
    ),
  );
}

test('a settings read that fails while a firing is claimed costs one look, not the scheduler', async () => {
  let reads = 0;
  const { first, next } = await looking(
    ['check'],
    (store) => ({
      // The first read is the server's own as it starts; the second is the claim's.
      sections: Effect.suspend(() => (++reads === 2 ? Effect.fail(lost) : store.sections)),
    }),
    ({ reports, pass }) =>
      Effect.gen(function* () {
        yield* settled(Effect.sync(() => reads >= 2));
        const first = yield* reports;
        yield* pass(5);
        yield* settled(Effect.map(reports, ({ length }) => length > 0));
        return { first, next: yield* reports };
      }),
  );
  expect(first).toEqual([]);
  expect(logged).toContain(
    'The scheduler could not claim due firings: The store was briefly unavailable.',
  );
  expect(next).toEqual(['check']);
});

test('a claim that keeps failing is tried every five seconds, and what it did start still runs', async () => {
  let claims = 0;
  const seen = await looking(
    ['first', 'second'],
    (store) => ({
      executeAll: (commands) =>
        commands.some((c) => c._tag === 'StartExecution' && c.scheduleId === 'second')
          ? Effect.suspend(() => {
              claims += 1;
              return Effect.fail(lost);
            })
          : store.executeAll(commands),
    }),
    ({ reports, pass }) =>
      Effect.gen(function* () {
        yield* settled(Effect.map(reports, ({ length }) => length > 0));
        const atOnce = { claims, reports: yield* reports };
        yield* pass(4);
        yield* settled(Effect.succeed(true));
        const soon = claims;
        yield* pass(1);
        yield* settled(Effect.sync(() => claims > soon));
        return { atOnce, soon, later: claims };
      }),
  );
  expect(seen).toEqual({ atOnce: { claims: 1, reports: ['first'] }, soon: 1, later: 2 });
});
