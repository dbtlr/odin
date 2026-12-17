import { Effect, Exit, Option } from 'effect';
import { TestClock } from 'effect/testing';
import { expect, test } from 'vite-plus/test';
import {
  createSchedule,
  deleteSchedule,
  editSchedule,
  grantAdvanceApproval,
  pauseSchedule,
  resumeSchedule,
} from '../src/schedules/operations.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, tempStoreRunner } from './fixtures.ts';
import { diskCheck } from './fixtures/schedules.ts';

const withStore = tempStoreRunner();
const run = <A, E>(program: Effect.Effect<A, E, ThreadStore>) =>
  withStore(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse('2027-01-04T06:00:00.000Z'));
      return yield* program;
    }).pipe(Effect.provide(TestClock.layer())),
  );

const configured = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
});

test('a fresh store has no Schedules', async () => {
  const listed = await run(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      return yield* store.schedules('Odin');
    }),
  );
  expect(listed).toEqual([]);
});

test('a new Schedule gets a dedicated Thread of its own Agent and keeps its definition', async () => {
  const created = await run(
    Effect.gen(function* () {
      yield* configured;
      const schedule = yield* createSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
      });
      const store = yield* ThreadStore;
      return { schedule, thread: yield* store.thread('disk-thread') };
    }),
  );
  expect(created.thread).toEqual(Option.some({ id: 'disk-thread', agentName: 'Odin' }));
  expect(created.schedule).toMatchObject({
    id: 'disk-check',
    agentName: 'Odin',
    status: 'active',
    cursor: '2027-01-04T06:00:00.000Z',
    approval: null,
    definition: { ...diskCheck, destination: 'disk-thread' },
  });
});

test('edits and pauses survive a restart, and a deleted Schedule stays deleted', async () => {
  await run(
    Effect.gen(function* () {
      yield* configured;
      yield* createSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
      });
      yield* createSchedule({
        scheduleId: 'brief',
        agentName: 'Odin',
        definition: {
          ...diskCheck,
          name: 'Morning brief',
          work: { kind: 'agent' },
          destination: { kind: 'dedicated', threadId: 'brief-thread' },
        },
      });
      yield* editSchedule('disk-check', (current) => ({ ...current, maxActive: 3 }));
      yield* pauseSchedule('disk-check');
      yield* deleteSchedule('brief');
    }),
  );
  const reopened = await run(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const before = yield* store.schedules('Odin');
      yield* store.rebuildProjections;
      const after = yield* store.schedules('Odin');
      const recreate = yield* Effect.exit(
        createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: { ...diskCheck, destination: { kind: 'thread', threadId: 'brief-thread' } },
        }),
      );
      return { before, after, recreate, deleted: yield* store.schedule('brief') };
    }),
  );
  expect(
    reopened.before.map(({ id, status, definition }) => [id, status, definition.maxActive]),
  ).toEqual([['disk-check', 'paused', 3]]);
  expect(reopened.after).toEqual(reopened.before);
  expect(reopened.deleted).toEqual(Option.none());
  expect(Exit.isFailure(reopened.recreate)).toBe(true);
});

test('an invalid edit is refused and keeps the Schedule as it was', async () => {
  const result = await run(
    Effect.gen(function* () {
      yield* configured;
      yield* createSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
      });
      const refused = yield* Effect.flip(
        editSchedule('disk-check', (current) => ({
          ...current,
          rule: { kind: 'cron', expression: '61 * * * *', timeZone: 'Europe/Berlin' },
        })),
      );
      const store = yield* ThreadStore;
      return { refused, kept: yield* store.schedule('disk-check') };
    }),
  );
  expect(result.refused.message).toMatch(/minute field “61”/);
  expect(Option.getOrThrow(result.kept).definition.rule).toEqual(diskCheck.rule);
});

test('a move turns destination history off and keeps memory, tool grants and the approval', async () => {
  const moved = await run(
    Effect.gen(function* () {
      yield* configured;
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'OpenThread', threadId: 'main', agentName: 'Odin' });
      yield* createSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: {
          ...diskCheck,
          access: { tools: ['fleet_disk_usage'], history: true, memory: true, ownExecutions: true },
          destination: { kind: 'dedicated', threadId: 'disk-thread' },
        },
      });
      yield* grantAdvanceApproval('disk-check', { ...diskCheck.work.action, version: '3' });
      return yield* editSchedule('disk-check', (current) => ({ ...current, destination: 'main' }));
    }),
  );
  expect(moved.definition.destination).toBe('main');
  expect(moved.definition.access).toEqual({
    tools: ['fleet_disk_usage'],
    history: false,
    memory: true,
    ownExecutions: true,
  });
  expect(moved.approval).toEqual({ ...diskCheck.work.action, version: '3' });
});

test('timing, concurrency and missed-firing edits keep the approval across a restart; a changed call drops it', async () => {
  const approval = { ...diskCheck.work.action, version: '3' };
  await run(
    Effect.gen(function* () {
      yield* configured;
      yield* createSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
      });
      yield* grantAdvanceApproval('disk-check', approval);
      yield* editSchedule('disk-check', (current) => ({
        ...current,
        rule: { kind: 'interval', minutes: 60, from: '2027-01-04T06:00:00.000Z' },
        maxActive: 3,
        missed: 'replay',
        reporting: 'findings-and-failures',
      }));
    }),
  );
  const after = await run(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const kept = Option.getOrThrow(yield* store.schedule('disk-check')).approval;
      const changed = yield* editSchedule('disk-check', (current) => ({
        ...current,
        work: {
          kind: 'action',
          action: { tool: 'fleet_disk_usage', arguments: { host: 'midgard' } },
          report: 'direct',
        },
      }));
      return { kept, dropped: changed.approval };
    }),
  );
  expect(after.kept).toEqual(approval);
  expect(after.dropped).toBe(null);
});

test('an approval must name the exact fixed action', async () => {
  const refused = await run(
    Effect.gen(function* () {
      yield* configured;
      yield* createSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
      });
      return yield* Effect.flip(
        grantAdvanceApproval('disk-check', {
          tool: 'fleet_disk_usage',
          arguments: { host: 'midgard' },
          version: '3',
        }),
      );
    }),
  );
  expect(refused.message).toMatch(/exact fixed action/);
});

test('pausing and resuming restarts the count, so firings due while paused never run', async () => {
  const resumed = await run(
    Effect.gen(function* () {
      yield* configured;
      yield* createSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
      });
      yield* pauseSchedule('disk-check');
      yield* TestClock.setTime(Date.parse('2027-01-05T06:00:00.000Z'));
      return yield* resumeSchedule('disk-check');
    }),
  );
  expect(resumed).toMatchObject({ status: 'active', cursor: '2027-01-05T06:00:00.000Z' });
});
