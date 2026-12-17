// Reading a Schedule's private execution history on demand (ADR-0012): from
// the owner's chat, any Schedule of the Agent; never another Agent's.
import { Effect, Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import { createSchedule } from '../src/schedules/operations.ts';
import { scheduleHistoryTool } from '../src/schedules/history-tool.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, tempStoreRunner } from './fixtures.ts';
import { diskCheck } from './fixtures/schedules.ts';
import { at, countingTool, setTime, testScheduler } from './fixtures/scheduler.ts';

const withStore = tempStoreRunner();

const Listed = Schema.Struct({
  scheduleId: Schema.String,
  executions: Schema.Array(
    Schema.Struct({ executionId: Schema.String, dueAt: Schema.String, outcome: Schema.String }),
  ),
});

test('the owner’s chat reads any Schedule of its Agent, in full, and no other Agent’s', async () => {
  const { tool } = countingTool('fleet_disk_usage', 'read', () => '/var is 91% full.');
  const result = await withStore(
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
        yield* testScheduler({ tools: [tool] }).scheduler.tick('Odin');
        const read = (agentName: string, args: string) =>
          Effect.flatMap(
            scheduleHistoryTool(store, { kind: 'owner', agentName }).prepare(args),
            ({ run }) => Effect.result(run),
          );
        return {
          listed: yield* read('Odin', '{"scheduleId":"disk-check"}'),
          detail: yield* read('Odin', '{"scheduleId":"disk-check","executionId":"x1"}'),
          foreign: yield* read('Hermes', '{"scheduleId":"disk-check"}'),
        };
      }),
    ),
  );
  if (result.listed._tag !== 'Success' || result.detail._tag !== 'Success') {
    throw new Error('The owner could not read the history.');
  }
  expect(Schema.decodeUnknownSync(Listed)(result.listed.success)).toMatchObject({
    scheduleId: 'disk-check',
    executions: [{ executionId: 'x1', dueAt: '2027-01-04T07:30:00.000Z', outcome: 'reported' }],
  });
  expect(JSON.stringify(result.detail.success)).toContain('fleet_disk_usage');
  expect(result.foreign._tag).toBe('Failure');
});
