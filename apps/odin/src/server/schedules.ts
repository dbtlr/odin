import { ThreadStore, configuredJudge, makeScheduler, startRun, textAdapterFor } from '@odin/core';
import type {
  ConnectionPool,
  DrivenExecutions,
  MemoryProvider,
  OdinConfig,
  RunInForce,
  RunStop,
  ScheduleCatalog,
  ScheduledModel,
  Scheduler,
  StoreError,
} from '@odin/core';
import { Clock, Context, Duration, Effect, Option, Scope } from 'effect';
import { loadConfig } from './config.ts';
import { readSettings, runtimeAgent } from './settings-store.ts';
import type { SavedSettings } from './settings-store.ts';

// The scheduler in the Odin server: it starts with the Thread
// store, with no client attached, and keeps running for the life of the
// process. It claims due firings, runs each execution in its Schedule's
// private history, and delivers reports to Threads as they become free.

/**
 * The tools a Schedule may be granted or approved to call: those the
 * Connections list now, with each one's display name and enforced version.
 * The owner's UI and the Agent's Schedule tools read the same list.
 */
export function scheduleCatalog(connections: ConnectionPool): Effect.Effect<ScheduleCatalog> {
  return Effect.map(connections.tools, ({ tools }) =>
    tools.flatMap((tool) =>
      tool.connection === undefined
        ? []
        : [
            {
              name: tool.name,
              connection: tool.connection,
              ...(tool.title !== undefined && { title: tool.title }),
              ...(tool.version !== undefined && { version: tool.version }),
            },
          ],
    ),
  );
}

/** Logs what the scheduler could not do; the server keeps running. */
const report = (what: string) => (error: { readonly message: string }) =>
  Effect.sync(() => console.error(`The scheduler could not ${what}: ${error.message}`));

/** The longest the scheduler sleeps between looks at the Schedules. */
const maxSleepMs = 30_000;
/** How long it waits after a look that could not claim, so a firing that stays due is not tried without a pause. */
const failedClaimSleepMs = 5000;

export interface ServerScheduler {
  readonly scheduler: Scheduler;
  /** The hosted Agent whose Schedules run. */
  readonly agentName: string;
  /** Drives an execution in the background: after recovery, or after the owner answered its Approval. */
  readonly continueExecution: (executionId: string) => Effect.Effect<void>;
}

/**
 * Makes the scheduler and its Judge when the store opens. Each Run reads
 * the saved Agent, its model and the available Connection tools when it
 * starts or continues, and decides each call under the Policy table the store
 * holds when the call is decided.
 */
export function serverScheduler({
  bootConfig,
  storeContext,
  scope,
  agentName,
  connections,
  memory,
  inForceOf,
  liveRuns,
  driving,
}: {
  /** The configuration the store opened with, used whenever a later read fails. */
  readonly bootConfig: OdinConfig;
  readonly storeContext: Context.Context<ThreadStore>;
  readonly scope: Scope.Scope;
  readonly agentName: string;
  readonly connections: ConnectionPool;
  readonly memory: MemoryProvider<never> | undefined;
  readonly inForceOf: (saved: SavedSettings) => RunInForce;
  readonly liveRuns: {
    register: (runId: string, stop: RunStop) => void;
    forget: (runId: string, stop: RunStop) => void;
  };
  /** The executions this process is driving, kept across a reload of the server's modules. */
  readonly driving: DrivenExecutions;
}): Effect.Effect<ServerScheduler, StoreError> {
  return Effect.gen(function* () {
    const store = Context.get(storeContext, ThreadStore);
    const config: Effect.Effect<OdinConfig> = loadConfig.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error(`The scheduler could not read the configuration: ${error.message}`);
          return bootConfig;
        }),
      ),
    );
    const saved = readSettings(store);
    const settings0 = yield* saved;
    const agent0 = runtimeAgent(bootConfig, settings0);
    const model: Effect.Effect<ScheduledModel | undefined, StoreError> = Effect.gen(function* () {
      const current = yield* config;
      const settings = yield* saved;
      const agent = runtimeAgent(current, settings);
      if (agent === undefined) {
        return undefined;
      }
      const adapter = yield* textAdapterFor({ model: agent.model, env: process.env }).pipe(
        Effect.option,
      );
      if (Option.isNone(adapter)) {
        return undefined;
      }
      return {
        model: { provider: settings.model.provider, model: agent.model.model },
        instructions: agent.instructions,
        chunks: ({ wrapFetch, messages, tools, instructions, threadId, runId }) =>
          startRun({
            agent: { ...agent, instructions },
            adapter: adapter.value,
            messages,
            threadId,
            runId,
            tools,
            wrapFetch,
          }),
      } satisfies ScheduledModel;
    });
    const scheduler = makeScheduler({
      ...(agent0 !== undefined && {
        judge: configuredJudge({
          config: bootConfig,
          agent: agent0,
          provider: settings0.model.provider,
          env: process.env,
        }),
      }),
      model,
      tools: Effect.map(connections.tools, ({ tools, warnings }) => {
        for (const warning of warnings) {
          console.error(warning);
        }
        return tools;
      }),
      ...(memory !== undefined && { memory }),
      inForce: Effect.map(saved, inForceOf),
      liveRuns,
      driving,
    });
    const inStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore>) =>
      Effect.provideContext(effect, storeContext);
    const continueExecution = (executionId: string) =>
      inStore(scheduler.drive(executionId)).pipe(
        Effect.catch(report(`run the execution ${executionId}`)),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    // Each look claims what is due, drives in the background each execution
    // that has no driver, which are the new ones and any a store failure left
    // behind, and delivers what it can; then it sleeps until the next firing
    // is due, or at most half a minute.
    const look = Effect.gen(function* () {
      const claimed = yield* inStore(scheduler.claim(agentName)).pipe(
        Effect.as(true),
        Effect.catch((error) => Effect.as(report('claim due firings')(error), false)),
      );
      const undriven = yield* inStore(scheduler.undriven).pipe(
        Effect.catch((error) => Effect.as(report('read the active executions')(error), [])),
      );
      for (const id of undriven) {
        yield* continueExecution(id);
      }
      yield* inStore(scheduler.deliver).pipe(Effect.catch(report('deliver reports')));
      const next = yield* inStore(scheduler.nextDue(agentName)).pipe(
        Effect.catch((error) => Effect.as(report('read the next firing')(error), null)),
      );
      const now = yield* Clock.currentTimeMillis;
      const least = claimed ? 0 : failedClaimSleepMs;
      const wait = next === null ? maxSleepMs : Math.min(Math.max(next - now, least), maxSleepMs);
      yield* Effect.sleep(Duration.millis(wait));
    });
    yield* inStore(scheduler.settleAll).pipe(Effect.catch(report('settle executions')));
    yield* inStore(scheduler.watch.pipe(Scope.provide(scope))).pipe(Effect.forkIn(scope));
    yield* Effect.forever(look).pipe(Effect.forkIn(scope));
    return { scheduler, agentName, continueExecution };
  });
}

/** How many executions of every Schedule wait for the owner's answer to an Approval. */
export function waitingExecutions(store: typeof ThreadStore.Service) {
  return Effect.gen(function* () {
    let waiting = 0;
    for (const execution of yield* store.activeExecutions) {
      const run = Option.getOrUndefined(yield* store.run(execution.id));
      if (run?.status === 'waiting') {
        waiting += 1;
      }
    }
    return waiting;
  });
}
