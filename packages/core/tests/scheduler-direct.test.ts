// A Schedule's fixed action reported directly, with no Agent and no model:
// firing on time, quiet and unclear results, delivery to a busy
// Thread, and delivery exactly once across restarts.
import { Effect, Exit, Option } from 'effect';
import { expect, test } from 'vite-plus/test';
import {
  createSchedule,
  deleteSchedule,
  editSchedule,
  pauseSchedule,
} from '../src/schedules/operations.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { defaultPolicy, policyInForce, readPolicy } from '../src/policy.ts';
import type { ScheduleDefinition } from '../src/schedules/model.ts';
import { agent, openTurn, tempStoreRunner } from './fixtures.ts';
import { diskCheck } from './fixtures/schedules.ts';
import { at, countingTool, quiet, readBack, setTime, testScheduler } from './fixtures/scheduler.ts';

const withStore = tempStoreRunner();

const disk = (answer: Parameters<typeof countingTool>[2]) =>
  countingTool('fleet_disk_usage', 'read', answer);

/** The Agent, and the disk check reporting to its own Thread. */
const setUp = (definition: Partial<Omit<ScheduleDefinition, 'destination'>> = {}) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* createSchedule({
      scheduleId: 'disk-check',
      agentName: 'Odin',
      definition: {
        ...diskCheck,
        ...definition,
        destination: { kind: 'dedicated', threadId: 'disk-thread' },
      },
    });
  });

test('a direct report posts the tool result with no model, and returns a settled Thread', async () => {
  const { tool, calls } = disk(() => '/var is 91% full.');
  const { scheduler } = testScheduler({ tools: [tool] });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'SettleThread', agentId: 'Odin', threadId: 'disk-thread' });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        return {
          ...(yield* readBack('x1', 'disk-thread')),
          tags: (yield* store.events).map(({ event }) => event._tag),
          calls: yield* store.modelCalls('x1'),
          private: yield* store.runToolCalls('x1'),
        };
      }),
    ),
  );
  expect(calls).toEqual([{ host: 'valhalla' }]);
  expect(result.calls).toEqual([]);
  expect(Option.getOrThrow(result.execution)).toMatchObject({
    dueAt: '2027-01-04T07:30:00.000Z',
    outcome: 'reported',
    report: { text: '/var is 91% full.', author: 'scheduler' },
    deliveredAt: '2027-01-04T07:30:00.000Z',
  });
  expect(result.reports.map(({ text, report }) => [text, report?.scheduleName])).toEqual([
    ['/var is 91% full.', 'Disk check'],
  ]);
  // Delivering returned the settled Thread in the same transaction.
  expect(result.tags.slice(-2)).toEqual(['ReportDelivered', 'ThreadReturned']);
  expect(result.private).toMatchObject([
    { name: 'fleet_disk_usage', decision: 'allow', outcome: 'returned' },
  ]);
});

test.each([
  ['while a Policy rule cannot be read', [{ toolClass: 'nonsense', outcome: 'deny' }]],
  ['after that rule is removed', []],
])('a Schedule’s fixed read runs unasked %s', async (_when, rules) => {
  const { tool, calls } = disk(() => '/var is 91% full.');
  const { scheduler } = testScheduler({
    tools: [tool],
    policy: policyInForce(readPolicy({ rules })),
  });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return {
          ...(yield* readBack('x1', 'disk-thread')),
          approvals: yield* store.approvals('x1'),
        };
      }),
    ),
  );
  expect(calls).toHaveLength(1);
  expect(result.approvals).toEqual([]);
  expect(result.reports.map(({ text }) => text)).toEqual(['/var is 91% full.']);
});

test('in findings-and-failures mode an explicit quiet success stays private and leaves the Thread settled', async () => {
  const { tool } = disk(() => quiet('All disks under 80%.'));
  const { scheduler } = testScheduler({ tools: [tool] });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp({ reporting: 'findings-and-failures' });
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'SettleThread', agentId: 'Odin', threadId: 'disk-thread' });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        return {
          ...(yield* readBack('x1', 'disk-thread')),
          pending: yield* store.pendingReports,
          tags: (yield* store.events).map(({ event }) => event._tag),
          private: yield* store.runToolCalls('x1'),
        };
      }),
    ),
  );
  expect(Option.getOrThrow(result.execution)).toMatchObject({ outcome: 'quiet', report: null });
  expect(result.reports).toEqual([]);
  expect(result.pending).toEqual([]);
  expect(result.tags).not.toContain('ThreadReturned');
  expect(result.private).toMatchObject([
    { content: 'All disks under 80%.', nothingToReport: true },
  ]);
});

const fails = (): string => {
  throw new Error('df: /var unreadable');
};

test.each([
  ['ambiguous plain text', (): string => 'Looks fine to me.', 'reported'],
  ['a failure', fails, 'failed'],
] as const)(
  'in findings-and-failures mode %s still produces a report',
  async (_name, answer, outcome) => {
    const { tool } = disk(answer);
    const { scheduler } = testScheduler({ tools: [tool] });
    const result = await withStore(
      at(
        '2027-01-04T06:00:00.000Z',
        Effect.gen(function* () {
          yield* setUp({ reporting: 'findings-and-failures' });
          yield* setTime('2027-01-04T07:30:00.000Z');
          yield* scheduler.tick('Odin');
          return yield* readBack('x1', 'disk-thread');
        }),
      ),
    );
    expect(Option.getOrThrow(result.execution).outcome).toBe(outcome);
    expect(result.reports).toHaveLength(1);
  },
);

test('a quiet Agent reply cannot replace the failure of the action it interprets', async () => {
  const { tool } = disk(fails);
  const { scheduler } = testScheduler({ tools: [tool], replies: [{ text: 'NOTHING_TO_REPORT' }] });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp({
          work: { ...diskCheck.work, report: 'agent' },
          reporting: 'findings-and-failures',
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        return yield* readBack('x1', 'disk-thread');
      }),
    ),
  );
  expect(Option.getOrThrow(result.execution).outcome).toBe('failed');
  expect(result.reports[0]?.text).toContain('df: /var unreadable');
  expect(result.reports[0]?.report?.author).toBe('scheduler');
});

test('a report to a busy Thread waits, arrives once when it is free, and a restart neither repeats the work nor the post', async () => {
  const { tool, calls } = disk(() => '/var is 91% full.');
  const { scheduler } = testScheduler({ tools: [tool] });
  // The owner's Thread t1 has a Run running when the check fires.
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* store.executeAll(openTurn);
        yield* createSchedule({
          scheduleId: 'disk-check',
          agentName: 'Odin',
          definition: { ...diskCheck, destination: { kind: 'thread', threadId: 't1' } },
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
      }),
    ),
  );
  const waiting = await withStore(readBack('x1', 't1'));
  expect(Option.getOrThrow(waiting.execution)).toMatchObject({
    outcome: 'reported',
    endedAt: '2027-01-04T07:30:00.000Z',
    deliveredAt: null,
  });
  expect(waiting.reports).toEqual([]);
  // After a restart the owner's Run completes at noon, and the report arrives then.
  const restarted = testScheduler({ tools: [tool] }).scheduler;
  const delivered = await withStore(
    at(
      '2027-01-04T12:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* restarted.deliver;
        const stillBusy = (yield* readBack('x1', 't1')).reports.length;
        yield* store.execute({
          _tag: 'RecordAssistantMessage',
          runId: 'r1',
          step: 1,
          modelCallId: 'c1',
          messageId: 'm1',
          text: 'Hello.',
        });
        yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
        yield* restarted.deliver;
        yield* restarted.deliver;
        return { stillBusy, ...(yield* readBack('x1', 't1')) };
      }),
    ),
  );
  expect(delivered.stillBusy).toBe(0);
  expect(delivered.reports.map(({ text }) => text)).toEqual(['/var is 91% full.']);
  expect(Option.getOrThrow(delivered.execution).deliveredAt).toBe('2027-01-04T12:00:00.000Z');
  const again = await withStore(
    at(
      '2027-01-04T12:05:00.000Z',
      Effect.andThen(testScheduler({ tools: [tool] }).scheduler.deliver, readBack('x1', 't1')),
    ),
  );
  expect(again.reports).toHaveLength(1);
  expect(calls).toHaveLength(1);
});

test('a report keeps its original destination when the Schedule moves while it waits, even across a restart', async () => {
  const { tool } = disk(() => '/var is 91% full.');
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* store.executeAll(openTurn);
        yield* store.execute({ _tag: 'OpenThread', threadId: 'elsewhere', agentName: 'Odin' });
        yield* createSchedule({
          scheduleId: 'disk-check',
          agentName: 'Odin',
          definition: { ...diskCheck, destination: { kind: 'thread', threadId: 't1' } },
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* testScheduler({ tools: [tool] }).scheduler.tick('Odin');
        yield* editSchedule('disk-check', (current) => ({ ...current, destination: 'elsewhere' }));
      }),
    ),
  );
  const result = await withStore(
    at(
      '2027-01-04T09:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'FailRun', runId: 'r1', reason: 'Stopped for the test.' });
        // The next firing, at 09:00, goes to the new destination.
        yield* testScheduler({ tools: [tool], newId: () => 'x2' }).scheduler.tick('Odin');
        return {
          first: yield* readBack('x1', 't1'),
          moved: yield* readBack('x2', 'elsewhere'),
        };
      }),
    ),
  );
  expect(result.first.reports.map(({ report }) => report?.executionId)).toEqual(['x1']);
  expect(result.moved.reports.map(({ report }) => report?.executionId)).toEqual(['x2']);
});

test('a restart cannot turn a quiet success into a post', async () => {
  const { tool } = disk(() => quiet('All disks under 80%.'));
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp({ reporting: 'findings-and-failures' });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* testScheduler({ tools: [tool] }).scheduler.tick('Odin');
      }),
    ),
  );
  const after = await withStore(
    at(
      '2027-01-04T07:35:00.000Z',
      Effect.gen(function* () {
        const { scheduler } = testScheduler({ tools: [tool] });
        yield* scheduler.settleAll;
        yield* scheduler.deliver;
        return yield* readBack('x1', 'disk-thread');
      }),
    ),
  );
  expect(Option.getOrThrow(after.execution).outcome).toBe('quiet');
  expect(after.reports).toEqual([]);
});

test('a firing runs on time while its destination waits for the owner’s Approval, and the report waits', async () => {
  const { tool, calls } = disk(() => '/var is 91% full.');
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* store.executeAll([
          ...openTurn,
          {
            _tag: 'RecordAssistantMessage',
            runId: 'r1',
            step: 1,
            modelCallId: 'c1',
            messageId: 'm1',
            text: '',
            toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{"note":"hi"}' }],
          },
          {
            _tag: 'RecordPolicyTable',
            tableId: defaultPolicy.id,
            table: defaultPolicy.table,
            source: 'file',
          },
          {
            _tag: 'DecideToolCall',
            runId: 'r1',
            toolCallId: 'call-1',
            toolClass: 'consequential',
            principal: { kind: 'owner' },
            outcome: 'ask',
            rule: { source: 'file', rule: 1 },
            tableId: defaultPolicy.id,
            raisedForUnreadableRule: false,
          },
          {
            _tag: 'RequestApproval',
            runId: 'r1',
            toolCallId: 'call-1',
            approvalId: 'a1',
            text: { request: 'Send it?', approve: 'Send', deny: 'Don’t' },
            why: {
              source: 'policy',
              rule: { source: 'file', rule: 1 },
              raisedForUnreadableRule: false,
            },
          },
          { _tag: 'WaitForOwner', runId: 'r1' },
        ]);
        yield* createSchedule({
          scheduleId: 'disk-check',
          agentName: 'Odin',
          definition: {
            ...diskCheck,
            access: { ...diskCheck.access, history: true },
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* testScheduler({ tools: [tool] }).scheduler.tick('Odin');
        return { ...(yield* readBack('x1', 't1')), run: yield* store.run('r1') };
      }),
    ),
  );
  expect(calls).toHaveLength(1);
  expect(Option.getOrThrow(result.run).status).toBe('waiting');
  expect(Option.getOrThrow(result.execution)).toMatchObject({
    startedAt: '2027-01-04T07:30:00.000Z',
    outcome: 'reported',
    deliveredAt: null,
  });
  expect(result.reports).toEqual([]);
});

test('deleting a Schedule cannot strand a running execution or a pending Approval', async () => {
  const { tool } = countingTool('fleet_disk_usage', 'consequential');
  const { scheduler } = testScheduler({ tools: [tool] });
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        const [execution] = yield* scheduler.claim('Odin');
        const remove = deleteSchedule('disk-check');
        expect(Exit.isFailure(yield* Effect.exit(remove))).toBe(true);
        yield* scheduler.drive(execution.id);
        yield* pauseSchedule('disk-check');
        expect(Exit.isFailure(yield* Effect.exit(remove))).toBe(true);
        expect(Option.getOrThrow(yield* store.schedule('disk-check')).status).toBe('paused');
        expect((yield* store.approvals(execution.id))[0].state.kind).toBe('waiting');
        yield* store.execute({
          _tag: 'StopRun',
          runId: execution.id,
          principal: { kind: 'owner' },
        });
        yield* scheduler.settle(execution.id);
        yield* remove;
        expect(Option.isNone(yield* store.schedule('disk-check'))).toBe(true);
      }),
    ),
  );
});
