import { Clock, Effect, Option } from 'effect';
import type { CommandRejected } from './decider.ts';
import type { ApprovalAnswer, OwnerPrincipal, RunInForce } from './events.ts';
import type { ContinuedRun } from './recovery.ts';
import { ThreadStore } from './store.ts';
import type { StoreError } from './store.ts';

/**
 * Records `principal`'s answer to an Approval of a waiting Run, with the time
 * it arrived (docs/thread-store.md, "Waiting for the owner"). When it answers
 * the Run's last unanswered Approval, the same transaction continues the Run
 * under its own id with a new live output and what is in force now, as
 * recovery does after a restart, and the continued Run is returned for the
 * caller to start at once. Otherwise the Run keeps waiting and nothing is
 * returned.
 */
export function answerApproval({
  approvalId,
  answer,
  principal,
  inForce,
  newLiveOutputId,
}: {
  readonly approvalId: string;
  readonly answer: ApprovalAnswer;
  readonly principal: OwnerPrincipal;
  readonly inForce: RunInForce;
  readonly newLiveOutputId: () => string;
}): Effect.Effect<Option.Option<ContinuedRun>, StoreError | CommandRejected, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const answeredAt = new Date(yield* Clock.currentTimeMillis).toISOString();
    const recorded = yield* store.execute({
      _tag: 'AnswerApproval',
      approvalId,
      answer,
      principal,
      answeredAt,
      liveOutputId: newLiveOutputId(),
      inForce,
    });
    const continued = recorded.find(({ event }) => event._tag === 'RunContinued')?.event;
    if (continued?._tag !== 'RunContinued') {
      return Option.none();
    }
    const run = yield* store.run(continued.runId);
    return Option.map(run, (record) => ({ run: record, step: continued.step }));
  });
}
