import { Effect, Stream } from 'effect';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { configuredCompaction } from '../src/compaction.ts';
import { startRun } from '../src/run.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, modelSelection, openTurn, tempStoreRunner } from './fixtures.ts';
import { scriptedCompletions } from './fixtures/chat-completions.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';
import { turn } from './fixtures/history.ts';
import { standInJudge } from './fixtures/stand-in-judge.ts';
import { recordPolicy, sendNote } from './fixtures/test-tools.ts';
import { defaultPolicy } from '../src/policy.ts';
import { toolRegistry } from '../src/tools.ts';

// A provider's error text can repeat what the request held, so it stays in the
// store's records and out of the server log.

const providerText = 'The model stand-in refused the request.';
const refused: ScriptedReply = { status: 400 };
const withStore = tempStoreRunner();
let logged: () => string;

beforeEach(() => {
  const spies = (['log', 'info', 'debug', 'warn', 'error', 'dir'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  logged = () =>
    spies
      .flatMap((spy): ReadonlyArray<unknown> => spy.mock.calls.flat())
      .map((part) =>
        part instanceof Error ? `${part.message} ${part.stack}` : JSON.stringify(part),
      )
      .join('\n');
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs r1 over `earlier` text, and returns how the Run and its Model calls ended. */
const ran = (
  replies: ReadonlyArray<ScriptedReply>,
  extra: Partial<Parameters<typeof recordRun>[0]> = {},
  earlier = 'Hello.',
) =>
  withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        ...turn({ thread: 't1', n: 1, said: 'Earlier', replied: earlier }),
        ...openTurn.filter(({ _tag }) => _tag !== 'OpenThread'),
      ]);
      yield* recordPolicy(defaultPolicy);
      const model = scriptedCompletions(replies);
      yield* recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        ...extra,
        chunks: (record, messages) =>
          startRun({
            agent,
            adapter: model.adapter,
            threadId: 't1',
            runId: 'r1',
            tools: extra.tools,
            messages,
            wrapFetch: model.wrapFetch(record),
          }),
      }).pipe(Stream.runDrain);
      const events = (yield* store.events).map(({ event }) => event);
      return { events, calls: yield* store.modelCalls('r1') };
    }),
  );

test('a refused reply is recorded with the provider’s text, which the log leaves out', async () => {
  const { events, calls } = await ran([refused]);

  expect(events.at(-1)).toMatchObject({
    _tag: 'RunFailed',
    reason: expect.stringContaining(providerText),
  });
  expect(calls).toMatchObject([{ purpose: 'reply', outcome: 'failed' }]);
  expect(logged()).not.toContain(providerText);
});

test('a refused Judge call is recorded as a Judge Odin could not read, and the log leaves the provider’s text out', async () => {
  const { judge } = standInJudge([refused]);
  const note = { id: 'call-1', name: 'send_note', arguments: '{"note":"I am late."}' };
  const { events } = await ran([{ toolCalls: [note] }], {
    judge,
    tools: toolRegistry([sendNote(() => Effect.succeed('sent'))]),
  });

  expect(events).toContainEqual(
    expect.objectContaining({
      _tag: 'JudgeVerdictRecorded',
      failure: 'failed',
      reason: 'The Judge could not be read: its model call failed.',
    }),
  );
  expect(logged()).not.toContain(providerText);
});

test('a refused Compaction is recorded with the provider’s text, and the log names the Model call that holds it', async () => {
  const writer = scriptedCompletions([refused]);
  const compaction = configuredCompaction({
    config: { agent, compaction: { windows: [{ ...modelSelection, tokens: 12_000 }] } },
    agent,
    provider: 'Default',
    env: { TEST_KEY: 'test' },
  });
  const { calls } = await ran(
    [{ text: 'Done.' }],
    {
      compaction: {
        ...compaction,
        instructions: agent.instructions,
        summarize: (input, record) => compaction.summarize(input, writer.wrapFetch(record)),
      },
    },
    'A fact. '.repeat(5000),
  );

  const failed = calls.find(({ purpose }) => purpose === 'compaction');
  expect(failed).toMatchObject({
    outcome: 'failed',
    error: expect.stringContaining(providerText),
  });
  expect(logged()).toContain(`Compaction failed for Run r1. Model call ${failed?.id} records why.`);
  expect(logged()).not.toContain(providerText);
});
