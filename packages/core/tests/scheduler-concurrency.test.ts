// Firings over time (ADR-0012): the missed-firing rules after downtime and at
// the limit of active executions, executions that overlap and finish out of
// order, and what a restart keeps: no firing twice, a waiting execution still
// counts, a recorded result is reused and a write cut off is never retried.
import { Deferred, Effect, Fiber, Option, Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import { answerApproval } from '../src/thread-store/approvals.ts';
import { createSchedule } from '../src/schedules/operations.ts';
import type { MissedFirings, ScheduleDefinition } from '../src/schedules/model.ts';
import { recoverRuns } from '../src/thread-store/recovery.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { defineTool } from '../src/tools.ts';
import { defaultPolicy } from '../src/policy.ts';
import { makeScheduler } from '../src/schedules/scheduler.ts';
import { agent, inForce, tempStoreRunner } from './fixtures.ts';
import {
  at,
  countingTool,
  executionIds,
  readBack,
  setTime,
  testScheduler,
} from './fixtures/scheduler.ts';

const withStore = tempStoreRunner();

const every = (minutes: number) =>
  ({ kind: 'interval', minutes, from: '2027-01-04T06:00:00.000Z' }) as const;

const check = (
  tool: string,
  definition: Partial<Omit<ScheduleDefinition, 'destination'>> = {},
): Omit<ScheduleDefinition, 'destination'> => ({
  name: 'Check',
  instructions: '',
  rule: every(90),
  work: { kind: 'action', action: { tool, arguments: {} }, report: 'direct' },
  reporting: 'every-result',
  maxActive: 1,
  missed: 'latest',
  access: { tools: [], history: false, memory: false, ownExecutions: false },
  ...definition,
});

const configured = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.execute({ _tag: 'OpenThread', threadId: 'shared', agentName: 'Odin' });
});

const scheduleOn = (scheduleId: string, definition: Omit<ScheduleDefinition, 'destination'>) =>
  createSchedule({
    scheduleId,
    agentName: 'Odin',
    definition: { ...definition, destination: { kind: 'thread', threadId: 'shared' } },
  });

const duesOf = (scheduleId: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const executions = yield* store.executions({ scheduleId });
    return executions.map(({ dueAt, catchUp }) => [dueAt.slice(11, 16), catchUp]).toReversed();
  });

test('after downtime, three missed firings run the latest alone, none, or all in order, per Schedule, and never again', async () => {
  const { tool, calls } = countingTool('fleet_df', 'read', () => 'ok');
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        const rules: ReadonlyArray<MissedFirings> = ['latest', 'skip', 'replay'];
        for (const missed of rules) {
          yield* scheduleOn(missed, check('fleet_df', { missed, maxActive: 3 }));
        }
      }),
    ),
  );
  // The server was down from 06:00 to 11:00: 07:30, 09:00 and 10:30 were missed.
  const after = await withStore(
    at(
      '2027-01-04T11:00:00.000Z',
      Effect.gen(function* () {
        yield* testScheduler({ tools: [tool] }).scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return {
          latest: yield* duesOf('latest'),
          skip: yield* duesOf('skip'),
          replay: yield* duesOf('replay'),
          skipped: (yield* store.skippedFirings('skip')).map(({ dueAt }) => dueAt.slice(11, 16)),
        };
      }),
    ),
  );
  expect(after.latest).toEqual([['10:30', true]]);
  expect(after.skip).toEqual([]);
  expect(after.skipped.toSorted()).toEqual(['07:30', '09:00', '10:30']);
  expect(after.replay).toEqual([
    ['07:30', true],
    ['09:00', true],
    ['10:30', true],
  ]);
  // Another restart at the same time claims nothing again.
  const again = await withStore(
    at(
      '2027-01-04T11:05:00.000Z',
      Effect.gen(function* () {
        yield* testScheduler({ tools: [tool], newId: () => 'y' }).scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return yield* store.execution('y');
      }),
    ),
  );
  expect(again).toEqual(Option.none());
  expect(calls).toHaveLength(4);
});

test('at a limit of three, two running and one waiting for Approval hold the fourth firing, across a restart, until one ends', async () => {
  const { tool, calls } = countingTool('fleet_restart', 'consequential', () => 'restarted');
  const ids = executionIds();
  const scheduler = () => testScheduler({ tools: [tool], newId: ids }).scheduler;
  const held = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        for (const missed of ['latest', 'skip', 'replay'] as const) {
          yield* scheduleOn(
            missed,
            check('fleet_restart', { missed, maxActive: 3, rule: every(10), name: missed }),
          );
        }
        // 06:10 each Schedule's first firing waits for the owner's Approval.
        yield* setTime('2027-01-04T06:10:00.000Z');
        yield* scheduler().tick('Odin');
        // 06:20 and 06:30 start and are still running.
        yield* setTime('2027-01-04T06:20:00.000Z');
        yield* scheduler().claim('Odin');
        yield* setTime('2027-01-04T06:30:00.000Z');
        yield* scheduler().claim('Odin');
        // 06:40 arrives at the limit.
        yield* setTime('2027-01-04T06:40:00.000Z');
        yield* scheduler().tick('Odin');
        const store = yield* ThreadStore;
        return {
          active: (yield* store.schedules('Odin')).map(({ id, activeExecutions }) => [
            id,
            activeExecutions,
          ]),
          latest: yield* duesOf('latest'),
          skipped: (yield* store.skippedFirings('skip')).map(({ dueAt }) => dueAt.slice(11, 16)),
          replay: yield* duesOf('replay'),
          waiting: (yield* store.approvals('x1')).map(({ id }) => id),
        };
      }),
    ),
  );
  expect(held.active).toEqual([
    ['latest', 3],
    ['skip', 3],
    ['replay', 3],
  ]);
  expect(held.latest).toHaveLength(3);
  expect(held.skipped).toEqual(['06:40']);
  expect(held.replay).toHaveLength(3);
  expect(calls).toEqual([]);
  // After a restart the waiting execution still holds its place. Answering
  // it continues the same execution, and frees a place for the latest firing.
  const resumed = await withStore(
    at(
      '2027-01-04T06:45:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const before = Option.getOrThrow(yield* store.schedule('latest')).activeExecutions;
        yield* answerApproval({
          approvalId: held.waiting[0],
          answer: 'approved',
          principal: { kind: 'owner' },
          inForce,
          newLiveOutputId: () => 'live-x1',
        });
        yield* scheduler().drive('x1');
        yield* scheduler().tick('Odin');
        return { before, latest: yield* duesOf('latest'), first: yield* readBack('x1', 'shared') };
      }),
    ),
  );
  expect(resumed.before).toBe(3);
  expect(Option.getOrThrow(resumed.first.execution)).toMatchObject({
    dueAt: '2027-01-04T06:10:00.000Z',
    outcome: 'reported',
  });
  expect(resumed.latest.map(([due]) => due)).toEqual(['06:10', '06:20', '06:30', '06:40']);
  expect(calls).toHaveLength(1);
});

test('an Approval answered while the previous driver settles resumes the same execution once', async () => {
  const { tool, calls } = countingTool('fleet_restart', 'consequential', () => 'restarted');
  const { scheduler } = testScheduler({ tools: [tool] });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        yield* scheduleOn('restart', check(tool.name));
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.claim('Odin');
        const store = yield* ThreadStore;
        // Hold settlement after the wait is committed and visible to the owner.
        const waiting = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const first = yield* scheduler.drive('x1').pipe(
          Effect.provideService(ThreadStore, {
            ...store,
            execution: (id) =>
              Effect.gen(function* () {
                if (Option.getOrThrow(yield* store.run(id)).status === 'waiting') {
                  yield* Deferred.succeed(waiting, undefined);
                  yield* Deferred.await(release);
                }
                return yield* store.execution(id);
              }),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(waiting);
        const [approval] = yield* store.approvals('x1');
        yield* answerApproval({
          approvalId: approval.id,
          answer: 'approved',
          principal: { kind: 'owner' },
          inForce,
          newLiveOutputId: () => 'continued',
        });
        yield* scheduler.drive('x1');
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(first);
        return yield* readBack('x1', 'shared');
      }),
    ),
  );
  expect(calls).toHaveLength(1);
  expect(Option.getOrThrow(result.execution).outcome).toBe('reported');
  expect(result.reports.map(({ text }) => text)).toEqual(['restarted']);
});

test('overlapping executions that finish out of order each report on their own firing', async () => {
  const gates = [Deferred.makeUnsafe<string>(), Deferred.makeUnsafe<string>()];
  const begun = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
  let made = 0;
  const slow = defineTool({
    name: 'fleet_slow',
    description: 'A slow check.',
    toolClass: 'read',
    input: Schema.Struct({}),
    run: () =>
      Effect.gen(function* () {
        const index = made++;
        yield* Deferred.succeed(begun[index], undefined);
        return yield* Deferred.await(gates[index]);
      }),
    approval: () => ({ request: 'Run it?', approve: 'Run', deny: 'Don’t' }),
  });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        yield* scheduleOn('slow', check('fleet_slow', { maxActive: 2, rule: every(10) }));
        const ids = executionIds();
        yield* setTime('2027-01-04T06:10:00.000Z');
        const first = yield* Effect.forkChild(
          testScheduler({ tools: [slow], newId: ids }).scheduler.tick('Odin'),
        );
        yield* Deferred.await(begun[0]);
        yield* setTime('2027-01-04T06:20:00.000Z');
        const second = yield* Effect.forkChild(
          testScheduler({ tools: [slow], newId: ids }).scheduler.tick('Odin'),
        );
        yield* Deferred.await(begun[1]);
        yield* Deferred.succeed(gates[1], 'second firing');
        yield* Fiber.join(second);
        yield* Deferred.succeed(gates[0], 'first firing');
        yield* Fiber.join(first);
        return (yield* readBack('x1', 'shared')).reports;
      }),
    ),
  );
  expect(result.map(({ text, report }) => [report?.executionId, text])).toEqual([
    ['x2', 'second firing'],
    ['x1', 'first firing'],
  ]);
});

/** The commands a crashed server left behind for the fixed call of execution x1: its decision and start. */
const decidedAndStarted = (callId: string): ReadonlyArray<Command> => [
  { _tag: 'RecordPolicyTable', tableId: defaultPolicy.id, table: defaultPolicy.table } as const,
  {
    _tag: 'DecideToolCall',
    runId: 'x1',
    toolCallId: callId,
    toolClass: 'consequential',
    principal: { kind: 'schedule', scheduleId: 'restart' },
    outcome: 'allow',
    rule: { source: 'file', rule: 1 },
    tableId: defaultPolicy.id,
    raisedForUnreadableRule: false,
  } as const,
  {
    _tag: 'StartToolCall',
    runId: 'x1',
    step: 2,
    toolCallId: callId,
    toolClass: 'consequential',
    principal: { kind: 'schedule', scheduleId: 'restart' },
  } as const,
];

/** Claims the 07:30 firing of the restart Schedule, then records `after` as the crashed server did. */
const crashedDuring = (
  after: (callId: string) => ReadonlyArray<Command>,
  report: 'direct' | 'agent' = 'direct',
) =>
  Effect.gen(function* () {
    yield* configured;
    yield* scheduleOn(
      'restart',
      check('fleet_restart', {
        reporting: 'findings-and-failures',
        work: { kind: 'action', action: { tool: 'fleet_restart', arguments: {} }, report },
      }),
    );
    yield* setTime('2027-01-04T07:30:00.000Z');
    const { scheduler } = testScheduler({ newId: () => 'x1' });
    yield* scheduler.claim('Odin');
    const store = yield* ThreadStore;
    const [reply] = (yield* store.threadMessages('x1')).filter(({ role }) => role === 'assistant');
    const callId = reply.toolCalls[0].id;
    yield* store.executeAll(after(callId));
    return callId;
  });

const restart = (tool: Parameters<typeof testScheduler>[0]) =>
  Effect.gen(function* () {
    const continued = yield* recoverRuns({
      agent,
      inForce,
      newLiveOutputId: () => 'live-after',
      ownRuns: new Set(),
    });
    const { scheduler } = testScheduler(tool);
    for (const { run } of continued) {
      yield* scheduler.drive(run.threadId);
    }
    yield* scheduler.settleAll;
    return yield* readBack('x1', 'shared');
  });

test('a restart reuses a recorded result and never runs the action again', async () => {
  const { tool, calls } = countingTool('fleet_restart', 'consequential');
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      crashedDuring((callId) => [
        ...decidedAndStarted(callId),
        {
          _tag: 'EndToolCall',
          runId: 'x1',
          step: 3,
          toolCallId: callId,
          outcome: 'returned',
          content: 'restarted valhalla',
          durationMs: 40,
        },
      ]),
    ),
  );
  const result = await withStore(at('2027-01-04T07:31:00.000Z', restart({ tools: [tool] })));
  expect(calls).toEqual([]);
  expect(Option.getOrThrow(result.execution).outcome).toBe('reported');
  expect(result.reports.map(({ text }) => text)).toEqual(['restarted valhalla']);
});

test('stopping a running fixed write reports its unknown outcome', async () => {
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* crashedDuring(decidedAndStarted);
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'StopRun', runId: 'x1', principal: { kind: 'owner' } });
        yield* testScheduler().scheduler.settle('x1');
        return yield* readBack('x1', 'shared');
      }),
    ),
  );
  expect(Option.getOrThrow(result.execution).outcome).toBe('unknown');
  expect(result.reports[0]?.text).toMatch(/outcome is unknown/);
});

test.each([
  ['direct', undefined],
  ['agent', { text: 'NOTHING_TO_REPORT' }],
  ['agent', { status: 400 }],
] as const)(
  'a write cut off by a restart is reported as unknown and never retried (%s, %j)',
  async (report, reply) => {
    const { tool, calls } = countingTool('fleet_restart', 'consequential');
    await withStore(at('2027-01-04T06:00:00.000Z', crashedDuring(decidedAndStarted, report)));
    const result = await withStore(
      at('2027-01-04T07:31:00.000Z', restart({ tools: [tool], replies: reply ? [reply] : [] })),
    );
    expect(calls).toEqual([]);
    expect(Option.getOrThrow(result.execution).outcome).toBe('unknown');
    expect(result.reports[0]?.text).toMatch(/outcome is unknown/);
  },
);

test.each([{ text: 'NOTHING_TO_REPORT' }, { status: 400 }])(
  'an interrupted Agent write stays unknown after recovery with %j',
  async (reply) => {
    const { tool, calls } = countingTool('fleet_restart', 'consequential');
    await withStore(
      at(
        '2027-01-04T06:00:00.000Z',
        Effect.gen(function* () {
          yield* configured;
          yield* scheduleOn(
            'restart',
            check(tool.name, {
              work: { kind: 'agent' },
              instructions: 'Restart the test service.',
              reporting: 'findings-and-failures',
              access: { tools: [tool.name], history: false, memory: false, ownExecutions: false },
            }),
          );
          yield* setTime('2027-01-04T07:30:00.000Z');
          yield* testScheduler().scheduler.claim('Odin');
          const store = yield* ThreadStore;
          yield* store.executeAll([
            {
              _tag: 'RecordAssistantMessage',
              runId: 'x1',
              step: 1,
              modelCallId: 'c1',
              messageId: 'm1',
              text: '',
              toolCalls: [{ id: 't1', name: tool.name, arguments: '{}' }],
            },
            ...decidedAndStarted('t1'),
          ]);
        }),
      ),
    );
    const result = await withStore(
      at('2027-01-04T07:31:00.000Z', restart({ tools: [tool], replies: [reply] })),
    );
    expect(calls).toEqual([]);
    expect(Option.getOrThrow(result.execution).outcome).toBe('unknown');
    expect(result.reports[0]?.text).toMatch(/outcome is unknown/);
  },
);

test('a full Schedule waiting for capacity does not keep the server timer due in the past', async () => {
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        const { scheduler } = testScheduler();
        for (const missed of ['latest', 'replay'] as const) {
          yield* scheduleOn(missed, check('fleet_df', { missed, rule: every(10) }));
        }
        yield* scheduleOn('later', check('fleet_df', { rule: every(30) }));
        yield* setTime('2027-01-04T06:10:00.000Z');
        yield* scheduler.claim('Odin');
        yield* setTime('2027-01-04T06:20:00.000Z');
        expect(yield* scheduler.nextDue('Odin')).toBe(Date.parse('2027-01-04T06:30:00.000Z'));
      }),
    ),
  );
});

test('a timing edit sampled before a claim cannot reopen the same firing', async () => {
  const { tool, calls } = countingTool('fleet_df', 'read');
  const { scheduler } = testScheduler({ tools: [tool] });
  const due = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        const schedule = yield* scheduleOn('check', check(tool.name, { rule: every(5) }));
        const store = yield* ThreadStore;
        yield* setTime('2027-01-04T06:10:00.000Z');
        yield* scheduler.tick('Odin');
        // The editor read the previous rule just before the 06:10 claim committed.
        yield* store.execute({
          _tag: 'EditSchedule',
          scheduleId: schedule.id,
          revision: schedule.revision,
          definition: { ...schedule.definition, rule: every(10) },
          at: '2027-01-04T06:09:59.000Z',
        });
        yield* scheduler.tick('Odin');
        yield* setTime('2027-01-04T06:20:00.000Z');
        yield* scheduler.tick('Odin');
        return yield* duesOf(schedule.id);
      }),
    ),
  );
  expect(due.map(([time]) => time)).toEqual(['06:10', '06:20']);
  expect(calls).toHaveLength(2);
});

test('an edit between planning and claiming cannot run the old instructions with the new grants', async () => {
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        const initial = yield* scheduleOn('check', check('first'));
        const store = yield* ThreadStore;
        const scheduler = makeScheduler({
          policy: Effect.succeed(defaultPolicy),
          tools: Effect.succeed([]),
          model: Effect.succeed(undefined),
          inForce: store
            .execute({
              _tag: 'EditSchedule',
              scheduleId: 'check',
              definition: {
                ...initial.definition,
                work: { kind: 'agent' },
                instructions: 'New work',
              },
              at: '2027-01-04T07:30:00.000Z',
            })
            .pipe(Effect.orDie, Effect.as(inForce)),
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        expect((yield* scheduler.claim('Odin')).length).toBe(0);
        const [claimed] = yield* testScheduler().scheduler.claim('Odin');
        expect(claimed.scope.definition.instructions).toBe('New work');
      }),
    ),
  );
});
