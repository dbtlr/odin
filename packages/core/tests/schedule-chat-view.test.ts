// Delivered reports in the owner's live Thread list and transcript
// (docs/thread-store.md, "The live Thread list and transcript"): a dedicated
// Thread that holds only reports is listed under its Schedule's name, and a
// report sits in the transcript after the exchange it followed.
import { Effect } from 'effect';
import { expect, test } from 'vite-plus/test';
import { createSchedule, editSchedule } from '../src/schedules/operations.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, openTurn, tempStoreRunner } from './fixtures.ts';
import { diskCheck } from './fixtures/schedules.ts';
import { at, countingTool, setTime, testScheduler } from './fixtures/scheduler.ts';

const withStore = tempStoreRunner();

test('a dedicated Thread with only reports is listed under the Schedule’s name with its report', async () => {
  const { tool } = countingTool('fleet_disk_usage', 'read', () => '/var is 91% full.');
  const { scheduler } = testScheduler({ tools: [tool] });
  const view = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* createSchedule({
          scheduleId: 'disk-check',
          agentName: 'Odin',
          definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        // Editing the Schedule must leave the earlier report's rule intact.
        yield* editSchedule('disk-check', (before) => ({
          ...before,
          rule: { ...diskCheck.rule, minutes: 60 },
        }));
        return yield* store.chatView('Odin', 'disk-thread');
      }),
    ),
  );
  expect(view.threads).toEqual([
    expect.objectContaining({
      threadId: 'disk-thread',
      title: 'Disk check',
      titleFromAttachment: false,
      activityAt: '2027-01-04T07:30:00.000Z',
      report: {
        scheduleId: 'disk-check',
        scheduleName: 'Disk check',
        executionId: 'x1',
        author: 'scheduler',
        deliveredAt: '2027-01-04T07:30:00.000Z',
      },
    }),
  ]);
  expect(view.threads[0]?.latest).toBeUndefined();
  expect(view.transcript).toEqual([]);
  expect(view.reports).toEqual([
    {
      scheduleId: 'disk-check',
      scheduleName: 'Disk check',
      executionId: 'x1',
      author: 'scheduler',
      deliveredAt: '2027-01-04T07:30:00.000Z',
      ranAt: '2027-01-04T07:30:00.000Z',
      rule: diskCheck.rule,
      text: '/var is 91% full.',
      afterInput: null,
    },
  ]);
});

test('a report into an owner’s Thread follows the exchange before it, and only the selected Thread has reports', async () => {
  const { tool } = countingTool('fleet_disk_usage', 'read', () => 'All disks are fine.');
  const { scheduler } = testScheduler({ tools: [tool] });
  const views = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* store.executeAll(openTurn);
        yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
        yield* createSchedule({
          scheduleId: 'disk-check',
          agentName: 'Odin',
          definition: { ...diskCheck, destination: { kind: 'thread', threadId: 't1' } },
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        return {
          selected: yield* store.chatView('Odin', 't1'),
          other: yield* store.chatView('Odin'),
        };
      }),
    ),
  );
  expect(views.selected.reports).toEqual([
    expect.objectContaining({ executionId: 'x1', text: 'All disks are fine.', afterInput: 'i1' }),
  ]);
  expect(views.other.reports).toEqual([]);
  const row = views.other.threads.find((each) => each.threadId === 't1');
  expect(row).toMatchObject({
    title: 'Hello?',
    activityAt: '2027-01-04T07:30:00.000Z',
    latest: { inputId: 'i1', status: 'completed' },
    report: { executionId: 'x1', scheduleName: 'Disk check' },
  });
});
