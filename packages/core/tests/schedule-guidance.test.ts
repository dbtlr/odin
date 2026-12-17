// The guidance the Schedule tools teach, shown end to end (ADR-0012): a
// repeatable cleanup becomes a fixed, approved action that the scheduler
// runs once per firing, and an unfamiliar target the action finds is
// reported to the Thread, never acted on, because a discovery widens nothing.
import { Effect } from 'effect';
import { expect, test } from 'vite-plus/test';
import { createManagedSchedule } from '../src/schedules/manage.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, tempStoreRunner } from './fixtures.ts';
import { at, countingTool, readBack, setTime, testScheduler } from './fixtures/scheduler.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';

const withStore = tempStoreRunner();

/** One firing's Model calls: the Agent tries to clean the new directory too, then reports. */
const firing = (n: number): ReadonlyArray<ScriptedReply> => [
  {
    toolCalls: [
      {
        id: `widen-${n}`,
        name: 'fleet_prune',
        arguments: JSON.stringify({ target: 'reports/2027-archive' }),
      },
    ],
  },
  {
    text: 'Removed 3 old reports. Found reports/2027-archive, which no earlier run has seen; I left it alone. Should later runs include it?',
  },
];

test('a known cleanup repeats each firing, and an unfamiliar target is reported without acting on it', async () => {
  // The cleanup removes only what it knows and names anything else it found.
  const { tool: unversioned, calls } = countingTool('fleet_prune', 'consequential', (args) =>
    args['target'] === 'reports/old'
      ? 'Removed 3 old reports. Found an unfamiliar directory reports/2027-archive and left it alone.'
      : 'Refused: not the approved target.',
  );
  // A versioned tool, so the owner can approve its exact call in advance.
  const prune = { ...unversioned, version: '1' };
  const action = { tool: 'fleet_prune', arguments: { target: 'reports/old' } };
  const { scheduler } = testScheduler({ tools: [prune], replies: [...firing(1), ...firing(2)] });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* createManagedSchedule({
          scheduleId: 'prune',
          agentName: 'Odin',
          definition: {
            name: 'Report cleanup',
            instructions:
              'Say what the cleanup removed. Treat anything unexpected as a finding to report; never act on it.',
            rule: { kind: 'interval', minutes: 60, from: '2027-01-04T06:00:00.000Z' },
            work: { kind: 'action', action, report: 'agent' },
            reporting: 'every-result',
            maxActive: 1,
            missed: 'latest',
            access: { tools: [], history: false, memory: false, ownExecutions: false },
            destination: { kind: 'dedicated', threadId: 'cleanup-thread' },
          },
          approval: { ...action, version: '1' },
        });
        yield* setTime('2027-01-04T07:00:00.000Z');
        yield* scheduler.tick('Odin');
        yield* setTime('2027-01-04T08:00:00.000Z');
        yield* scheduler.tick('Odin');
        return {
          first: yield* store.runToolCalls('x1'),
          second: yield* store.runToolCalls('x2'),
          thread: yield* readBack('x2', 'cleanup-thread'),
        };
      }),
    ),
  );
  // The approved call ran once per firing, exactly as approved; nothing else touched a target.
  expect(calls).toEqual([{ target: 'reports/old' }, { target: 'reports/old' }]);
  for (const run of [result.first, result.second]) {
    expect(run.map(({ name, outcome }) => [name, outcome])).toEqual([
      ['fleet_prune', 'returned'],
      ['fleet_prune', 'failed'],
    ]);
  }
  // The finding reached the Thread as each firing's report.
  expect(result.thread.reports.map(({ text }) => text)).toEqual([
    expect.stringContaining('reports/2027-archive'),
    expect.stringContaining('reports/2027-archive'),
  ]);
});
