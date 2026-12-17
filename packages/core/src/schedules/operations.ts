import { Clock, Effect, Option } from 'effect';
import type { Command } from '../thread-store/decider.ts';
import type { StoreError } from '../thread-store/store.ts';
import { CommandRejected } from '../thread-store/decider.ts';
import { ThreadStore } from '../thread-store/store.ts';
import type { ScheduleRecord } from './decide.ts';
import type { AdvanceApproval, ScheduleDefinition } from './model.ts';

// The operations on a Schedule that the owner's UI and the Agent's Schedule
// tools share (ADR-0012). Each is one Thread store transaction; a refused
// one changes nothing and fails with the sentence that says why.

/** Where a new Schedule reports: a Thread of its own, opened now, or an existing Thread. */
export type DestinationChoice =
  | { readonly kind: 'dedicated'; readonly threadId: string }
  | { readonly kind: 'thread'; readonly threadId: string };

/** A new Schedule's definition, with its destination still to open. */
export type ScheduleInput = Omit<ScheduleDefinition, 'destination'> & {
  readonly destination: DestinationChoice;
};

type Failure = CommandRejected | StoreError;

const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

/** The Schedule `scheduleId` as it is after a change, or a failure when it is gone. */
function current(scheduleId: string): Effect.Effect<ScheduleRecord, Failure, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const found = yield* store.schedule(scheduleId);
    if (Option.isNone(found)) {
      return yield* new CommandRejected({
        rule: 'ScheduleNotFound',
        message: `No Schedule has the id ${scheduleId}.`,
      });
    }
    return found.value;
  });
}

function execute(commands: ReadonlyArray<Command>) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* store.executeAll(commands);
  });
}

/**
 * Creates a Schedule under its stable id, which the Policy and every grant
 * name and which never changes. A dedicated destination opens a new Thread
 * of the Agent in the same transaction. Nothing is granted unless the
 * definition grants it, and the rule counts from now.
 */
export function createSchedule({
  scheduleId,
  agentName,
  definition,
  active = true,
}: {
  readonly scheduleId: string;
  readonly agentName: string;
  readonly definition: ScheduleInput;
  readonly active?: boolean;
}): Effect.Effect<ScheduleRecord, Failure, ThreadStore> {
  return Effect.gen(function* () {
    const { destination } = definition;
    const at = yield* now;
    yield* execute([
      ...(destination.kind === 'dedicated'
        ? [{ _tag: 'OpenThread' as const, threadId: destination.threadId, agentName }]
        : []),
      {
        _tag: 'CreateSchedule',
        scheduleId,
        agentName,
        definition: { ...definition, destination: destination.threadId },
        active,
        at,
      },
    ]);
    return yield* current(scheduleId);
  });
}

/**
 * Replaces a Schedule's definition with `update` of the current one. A new
 * destination turns history access off. A changed fixed action drops its
 * advance approval; any other edit keeps it. `revision`, when given, refuses
 * the edit if the Schedule changed since it was read.
 */
export function editSchedule(
  scheduleId: string,
  update: (definition: ScheduleDefinition) => ScheduleDefinition,
  revision?: string,
): Effect.Effect<ScheduleRecord, Failure, ThreadStore> {
  return Effect.gen(function* () {
    const before = yield* current(scheduleId);
    yield* execute([
      {
        _tag: 'EditSchedule',
        scheduleId,
        definition: update(before.definition),
        at: yield* now,
        revision,
      },
    ]);
    return yield* current(scheduleId);
  });
}

export function pauseSchedule(scheduleId: string) {
  return Effect.andThen(execute([{ _tag: 'PauseSchedule', scheduleId }]), current(scheduleId));
}

/** Resumes a paused Schedule. Its rule counts from now, so firings due while paused never run. */
export function resumeSchedule(scheduleId: string) {
  return Effect.gen(function* () {
    yield* execute([{ _tag: 'ResumeSchedule', scheduleId, at: yield* now }]);
    return yield* current(scheduleId);
  });
}

/** Deletes a Schedule for good. Its private execution history is kept. */
export function deleteSchedule(scheduleId: string) {
  return Effect.asVoid(execute([{ _tag: 'DeleteSchedule', scheduleId }]));
}

/**
 * Records the owner's advance approval of the Schedule's fixed action, which
 * must be its exact tool and arguments, with the version the tool enforces.
 * Only the owner grants it; it gives the Agent nothing.
 */
export function grantAdvanceApproval(scheduleId: string, approval: AdvanceApproval) {
  return Effect.andThen(
    execute([{ _tag: 'GrantAdvanceApproval', scheduleId, approval }]),
    current(scheduleId),
  );
}

export function revokeAdvanceApproval(scheduleId: string) {
  return Effect.andThen(
    execute([{ _tag: 'RevokeAdvanceApproval', scheduleId }]),
    current(scheduleId),
  );
}
