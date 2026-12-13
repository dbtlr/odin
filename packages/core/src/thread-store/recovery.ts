import { Effect } from 'effect';
import type { AgentRecord, CommandRejected, RunRecord } from './decider.ts';
import { ThreadStore } from './store.ts';
import type { StoreError } from './store.ts';

/**
 * Recovery at boot (docs/thread-store.md): settles every Run left `running` by
 * a server process that stopped. In one transaction it records the saved Agent
 * when its provider resolves, then sends Recover Run for each such Run, which fails it and starts a
 * retry for its Input unless the Run was already a retry. Returns the retries,
 * which the caller starts.
 *
 * Only the Odin server's own opening of the store calls this. `ownRuns` names
 * the Runs that the calling process started; they are live, so they are left
 * alone.
 */
export function recoverRuns({
  agent,
  newRunId,
  ownRuns,
}: {
  readonly agent: AgentRecord | undefined;
  readonly newRunId: () => string;
  readonly ownRuns: ReadonlySet<string>;
}): Effect.Effect<ReadonlyArray<RunRecord>, StoreError | CommandRejected, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const interrupted = (yield* store.runningRuns).filter((run) => !ownRuns.has(run.id));
    if (interrupted.length === 0) {
      return [];
    }
    const recorded = yield* store.executeAll([
      ...(agent ? [{ _tag: 'ConfigureAgent' as const, agent }] : []),
      ...interrupted.map((run) => ({
        _tag: 'RecoverRun' as const,
        runId: run.id,
        retryRunId: newRunId(),
      })),
    ]);
    return recorded.flatMap(({ event }): Array<RunRecord> =>
      event._tag === 'RunStarted'
        ? [{ id: event.runId, threadId: event.threadId, inputId: event.inputId, status: 'running' }]
        : [],
    );
  });
}
