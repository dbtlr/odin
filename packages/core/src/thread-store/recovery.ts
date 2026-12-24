import { Effect } from 'effect';
import type { AgentRecord, CommandRejected, RunRecord } from './decider.ts';
import type { RunInForce } from './events.ts';
import { ThreadStore } from './store.ts';
import type { StoreError } from './store.ts';

/** A Run that recovery continues: where it continues from, and the live output it streams to. */
export interface ContinuedRun {
  readonly run: RunRecord;
  /** The Run's last recorded step; its next Model call records the step after it. */
  readonly step: number;
}

/**
 * Recovery at boot (docs/thread-store.md): settles every Run left `running` by
 * a server process that stopped. In one transaction it records the saved Agent
 * when its provider resolves, then sends Recover Run for each such Run, which
 * completes a Run whose recorded steps already end it, fails a Run cut off
 * twice at the same step with no progress, and otherwise continues the Run under its own id
 * with a new live output. Returns the continued Runs, which the caller starts.
 *
 * Only the Odin server's own opening of the store calls this. `ownRuns` names
 * the Runs that the calling process is running; they are live, so they are
 * left alone.
 */
export function recoverRuns({
  agent,
  inForce,
  newLiveOutputId,
  ownRuns,
}: {
  readonly agent: AgentRecord | undefined;
  readonly inForce: RunInForce;
  readonly newLiveOutputId: () => string;
  readonly ownRuns: ReadonlySet<string>;
}): Effect.Effect<ReadonlyArray<ContinuedRun>, StoreError | CommandRejected, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const cutOff = (yield* store.runningRuns).filter((run) => !ownRuns.has(run.id));
    if (cutOff.length === 0) {
      return [];
    }
    const recorded = yield* store.executeAll([
      ...(agent ? [{ _tag: 'ConfigureAgent' as const, agent }] : []),
      ...cutOff.map((run) => ({
        _tag: 'RecoverRun' as const,
        runId: run.id,
        liveOutputId: newLiveOutputId(),
        inForce,
      })),
    ]);
    const byId = new Map(cutOff.map((run) => [run.id, run]));
    return recorded.flatMap(({ event }): Array<ContinuedRun> => {
      const run = event._tag === 'RunContinued' ? byId.get(event.runId) : undefined;
      return event._tag === 'RunContinued' && run !== undefined
        ? [
            {
              run: { ...run, liveOutput: event.liveOutputId, continuedAtStep: event.step },
              step: event.step,
            },
          ]
        : [];
    });
  });
}
