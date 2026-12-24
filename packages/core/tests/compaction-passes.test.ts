import type { FetchWrapper } from '@tanstack/ai';
import { Effect, Option, Schema, Stream } from 'effect';
import { expect, test, vi } from 'vite-plus/test';
import { configuredCompaction } from '../src/compaction.ts';
import { startRun } from '../src/run.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, modelSelection, openTurn, tempStoreRunner } from './fixtures.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';
import { scriptedCompletions } from './fixtures/chat-completions.ts';
import { turn } from './fixtures/history.ts';
import { diskCheck } from './fixtures/schedules.ts';

const withStore = tempStoreRunner();
const writer = { provider: 'Default', model: 'brief-model' };

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ messages: Schema.Array(Schema.Struct({ content: Schema.String })) }),
  ),
);

/**
 * An endpoint that holds `window` tokens and refuses a request whose messages
 * are larger. It decodes the body first, so the body's own escapes cost nothing.
 * Text of a `density` above 1 takes more tokens than Odin estimates.
 */
function sized(window: number, refused: Array<number>, density = 1): FetchWrapper {
  return (next) => async (input, init) => {
    const { messages } = decodeRequest(String(init?.body));
    const text = messages.map(({ content }) => content).join('');
    const size = Math.ceil((Buffer.byteLength(text) / 4) * density);
    if (size > window) {
      refused.push(size);
      return Response.json({ error: { message: 'Context too long.' } }, { status: 400 });
    }
    return next(input, init);
  };
}

interface Endpoints {
  readonly window: number;
  /** A separately configured writer's window. */
  readonly writerWindow?: number;
  readonly briefs: ReadonlyArray<ScriptedReply>;
  readonly density?: number;
}

/** Runs r1 against size-limited endpoints and reports what was sent and kept. */
function runSized({ window, writerWindow, briefs, density }: Endpoints) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const refused: Array<number> = [];
    const summaryModel = scriptedCompletions(briefs);
    const replyModel = scriptedCompletions([{ text: 'Done.' }]);
    const compaction = configuredCompaction({
      config: {
        agent,
        compaction: {
          windows: [
            { ...modelSelection, tokens: window },
            ...(writerWindow === undefined ? [] : [{ ...writer, tokens: writerWindow }]),
          ],
          ...(writerWindow !== undefined && { model: writer }),
        },
      },
      agent,
      provider: 'Default',
      env: { TEST_KEY: 'test' },
    });
    const chunks = yield* Stream.runCollect(
      recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        compaction: {
          ...compaction,
          instructions: agent.instructions,
          summarize: (input, record, hearing) =>
            compaction.summarize(
              input,
              summaryModel.wrapFetch((next) =>
                record(sized(writerWindow ?? window, refused, density)(next)),
              ),
              hearing,
            ),
        },
        chunks: (record, messages) =>
          startRun({
            agent,
            adapter: replyModel.adapter,
            threadId: 't1',
            runId: 'r1',
            messages,
            wrapFetch: replyModel.wrapFetch((next) =>
              record(sized(window, refused, density)(next)),
            ),
          }),
      }),
    );
    const calls = yield* store.modelCalls('r1');
    const requests = yield* Effect.forEach(calls, (call) =>
      store.contextRequest(call.id).pipe(Effect.map(Option.getOrElse(() => ''))),
    );
    return {
      chunks: Array.from(chunks),
      calls,
      requests,
      refused,
      sent: summaryModel.state.requests + replyModel.state.requests,
      brief: yield* store.workingBrief('t1'),
      messages: (yield* store.threadMessages('t1')).map((message) => message.text),
      context: (yield* store.contextMessages('t1')).map((message) => message.text),
      run: Option.getOrThrow(yield* store.run('r1')),
    };
  });
}

/** A prior reply of `length` characters that names its Run. */
const reply = (n: number, length = 14_400) => `Fact ${n}. `.padEnd(length, 'x');

/** A Thread with one ended Run per reply, then the Run r1. */
const threadOf = (...replies: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.executeAll([
      { _tag: 'ConfigureAgent', agent },
      ...replies.flatMap((replied, i) =>
        turn({ thread: 't1', n: i + 1, said: `Question ${i + 1}`, replied }),
      ),
      ...openTurn.filter(({ _tag }) => replies.length === 0 || _tag !== 'OpenThread'),
    ]);
  });

const facts = (request: string) => [1, 2, 3, 4].filter((n) => request.includes(`Fact ${n}.`));

test('three large prior Runs on a small endpoint are briefed and answered without an oversized request', async () => {
  const result = await withStore(
    threadOf(reply(1), reply(2), reply(3)).pipe(
      Effect.andThen(
        runSized({ window: 8000, briefs: [{ text: 'First brief.' }, { text: 'Second brief.' }] }),
      ),
    ),
  );
  expect(result.refused).toEqual([]);
  expect(result.run.status).toBe('completed');
  expect(result.calls.at(-1)).toMatchObject({ purpose: 'reply', outcome: 'finished' });
  expect(result.brief).not.toBeNull();
});

test('a separate writer with a smaller window covers the history in several recorded passes', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* threadOf(reply(1), reply(2), reply(3), reply(4));
      const ran = yield* runSized({
        window: 8000,
        writerWindow: 5000,
        briefs: [{ text: 'Brief one.' }, { text: 'Brief two.' }, { text: 'Brief three.' }],
      });
      const store = yield* ThreadStore;
      yield* store.rebuildProjections;
      return { ...ran, rebuilt: yield* store.workingBrief('t1') };
    }),
  );
  expect(result.refused).toEqual([]);
  expect(result.calls.map((c) => [c.purpose, c.step, c.outcome, c.model])).toEqual([
    ['compaction', 1, 'finished', 'brief-model'],
    ['compaction', 1, 'finished', 'brief-model'],
    ['compaction', 1, 'finished', 'brief-model'],
    ['reply', 1, 'finished', modelSelection.model],
  ]);
  expect(result.requests.slice(0, 3).map(facts)).toEqual([[1], [2], [3]]);
  expect(result.requests[1]).toContain('Brief one.');
  expect(result.requests[2]).toContain('Brief two.');
  expect(result.requests[3]).toContain('Brief three.');
  expect(facts(result.requests[3])).toEqual([4]);
  expect(result.brief).toBe('Brief three.');
  expect(result.rebuilt).toBe('Brief three.');
});

test('a later pass that fails keeps the last brief, the transcript and the current Run', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await withStore(
    threadOf(reply(1), reply(2), reply(3), reply(4)).pipe(
      Effect.andThen(
        runSized({
          window: 8000,
          writerWindow: 5000,
          briefs: [{ text: 'Brief one.' }, { text: '   ' }],
        }),
      ),
    ),
  ).finally(() => error.mockRestore());
  expect(result.calls.map((c) => [c.purpose, c.outcome])).toEqual([
    ['compaction', 'finished'],
    ['compaction', 'failed'],
  ]);
  expect(result.brief).toBe('Brief one.');
  expect(result.context[0]).toBe('Question 2');
  expect(result.messages).toHaveLength(9);
  expect(result.messages.at(-1)).toBe('Hello?');
  expect(result.run.status).toBe('failed');
  expect(result.chunks.at(-1)).toMatchObject({
    type: 'RUN_ERROR',
    message: expect.stringContaining('Compaction failed.'),
  });
});

const tooSmall = /brief writer.*too small.*compaction\.windows/s;

test('when no whole Run fits the writer, nothing is sent and the Run fails with the reason', async () => {
  const result = await withStore(
    threadOf(reply(1), reply(2), reply(3)).pipe(
      Effect.andThen(runSized({ window: 8000, writerWindow: 2000, briefs: [] })),
    ),
  );
  expect(result.sent).toBe(0);
  expect(result.calls).toEqual([]);
  expect(result.brief).toBeNull();
  expect(result.messages).toHaveLength(7);
  expect(result.run.status).toBe('failed');
  expect(result.chunks).toMatchObject([
    { type: 'RUN_ERROR', message: expect.stringMatching(tooSmall) },
  ]);
});

test('a Run too large for the writer ends the passes after the ones that fit', async () => {
  const result = await withStore(
    threadOf(reply(1), reply(2, 36_000), reply(3)).pipe(
      Effect.andThen(
        runSized({ window: 8000, writerWindow: 5000, briefs: [{ text: 'Brief one.' }] }),
      ),
    ),
  );
  expect(result.calls.map((c) => [c.purpose, c.outcome])).toEqual([['compaction', 'finished']]);
  expect(result.refused).toEqual([]);
  expect(result.brief).toBe('Brief one.');
  expect(result.run.status).toBe('failed');
  expect(result.chunks.at(-1)).toMatchObject({ message: expect.stringMatching(tooSmall) });
});

const longBrief = 'The owner greeted the Agent, which offered help. Nothing is decided yet.';

test('a short Run before one too large for the writer is not sent alone, and the reason names the writer', async () => {
  const result = await withStore(
    threadOf('Hi!', reply(2, 36_000)).pipe(Effect.andThen(runSized({ window: 8000, briefs: [] }))),
  );
  expect(result.calls).toEqual([]);
  expect(result.run.status).toBe('failed');
  expect(result.chunks.at(-1)).toMatchObject({ message: expect.stringMatching(tooSmall) });
});

test('an early brief longer than what it covers does not cost a Thread that still fits its reply', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await withStore(
    threadOf(reply(1, 1500), reply(2, 29_500)).pipe(
      Effect.andThen(
        runSized({ window: 8000, writerWindow: 5000, briefs: [{ text: longBrief.repeat(30) }] }),
      ),
    ),
  ).finally(() => error.mockRestore());
  expect(result.calls.map((c) => [c.purpose, c.outcome])).toEqual([
    ['compaction', 'failed'],
    ['reply', 'finished'],
  ]);
  expect(result.brief).toBeNull();
  expect(result.run.status).toBe('completed');
});

test('a short Run is covered together with a large next one that still fits the writer', async () => {
  const result = await withStore(
    threadOf('Hi!', `Fact 2. ${'x'.repeat(27_000)}`).pipe(
      Effect.andThen(runSized({ window: 8000, briefs: [{ text: longBrief }] })),
    ),
  );
  expect(result.refused).toEqual([]);
  expect(result.calls.map((c) => [c.purpose, c.outcome])).toEqual([
    ['compaction', 'finished'],
    ['reply', 'finished'],
  ]);
  expect(result.requests[0]).toContain('Hi!');
  expect(facts(result.requests[0])).toEqual([2]);
});

test('the only Run left to cover may fill the whole window of the writer', async () => {
  const result = await withStore(
    threadOf(reply(1, 31_000)).pipe(
      Effect.andThen(runSized({ window: 8000, briefs: [{ text: 'Brief one.' }] })),
    ),
  );
  const [request] = result.requests;
  const sent = Buffer.byteLength(
    decodeRequest(request)
      .messages.map(({ content }) => content)
      .join(''),
  );
  expect(sent / 4).toBeGreaterThan(8000 * 0.96);
  expect(result.refused).toEqual([]);
  expect(result.calls.map((c) => [c.purpose, c.outcome])).toEqual([
    ['compaction', 'finished'],
    ['reply', 'finished'],
  ]);
});

test('a Run full of quotes that fits the writer once its body is decoded is briefed', async () => {
  const result = await withStore(
    threadOf(`Fact 1. ${'"'.repeat(12_000)}`, reply(2)).pipe(
      Effect.andThen(runSized({ window: 8000, briefs: [{ text: 'Brief one.' }] })),
    ),
  );
  expect(result.refused).toEqual([]);
  expect(result.calls.map((c) => [c.purpose, c.outcome])).toEqual([
    ['compaction', 'finished'],
    ['reply', 'finished'],
  ]);
  expect(facts(result.requests[0])).toEqual([1]);
});

/** Thread t1 with three delivered reports and no Input yet. */
const threadOfReports = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.executeAll([
    { _tag: 'ConfigureAgent', agent },
    ...openTurn.filter(({ _tag }) => _tag === 'OpenThread'),
    {
      _tag: 'CreateSchedule',
      scheduleId: 's1',
      agentName: agent.name,
      definition: { ...diskCheck, destination: 't1' },
      active: true,
      at: '2027-01-04T06:00:00.000Z',
    },
  ]);
  for (const n of [1, 2, 3]) {
    const { revision } = Option.getOrThrow(yield* store.schedule('s1'));
    const executionId = `x${n}`;
    yield* store.execute({
      _tag: 'StartExecution',
      revision,
      scheduleId: 's1',
      executionId,
      dueAt: new Date(Date.UTC(2027, 0, 4, 6) + n * 5_400_000).toISOString(),
      skipped: [],
      catchUp: false,
    });
    yield* store.execute({
      _tag: 'EndExecution',
      executionId,
      outcome: 'reported',
      report: { text: reply(n, 5000), author: 'agent' },
    });
    yield* store.execute({ _tag: 'DeliverReport', executionId });
  }
});

test.each([
  ['before the first Run', turn({ thread: 't1', n: 2, said: 'Dig into this', replied: reply(4) })],
  ['with no Run before the current one', []],
])('reports %s are a prefix of their own', async (_name, earlier) => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* threadOfReports;
      const store = yield* ThreadStore;
      yield* store.executeAll([
        ...earlier,
        ...openTurn.filter(({ _tag }) => _tag !== 'OpenThread'),
      ]);
      return yield* runSized({
        window: earlier.length > 0 ? 8000 : 4500,
        writerWindow: 8000,
        briefs: [{ text: 'All disks are fine.' }],
      });
    }),
  );
  expect(result.refused).toEqual([]);
  expect(result.calls.map((c) => [c.purpose, c.outcome])).toEqual([
    ['compaction', 'finished'],
    ['reply', 'finished'],
  ]);
  expect(facts(result.requests[0])).toEqual([1, 2, 3]);
  expect(result.context[0]).toBe(earlier.length > 0 ? 'Dig into this' : 'Hello?');
});

test('Runs whose text takes more tokens than estimated still fit the writer', async () => {
  const result = await withStore(
    threadOf(...Array.from({ length: 12 }, (_, i) => reply(i + 1, 3000))).pipe(
      Effect.andThen(
        runSized({
          window: 8000,
          density: 1.2,
          briefs: Array.from({ length: 5 }, () => ({ text: 'Brief.' })),
        }),
      ),
    ),
  );
  expect(result.refused).toEqual([]);
  expect(result.run.status).toBe('completed');
  expect(result.brief).toBe('Brief.');
});

test('a reply that still fits its window goes on when the writer cannot take any Run', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await withStore(
    threadOf(reply(1, 36_000)).pipe(
      Effect.andThen(runSized({ window: 12_000, writerWindow: 2000, briefs: [] })),
    ),
  ).finally(() => error.mockRestore());
  expect(result.calls.map((c) => c.purpose)).toEqual(['reply']);
  expect(result.requests[0]).toContain('Fact 1.');
  expect(result.run.status).toBe('completed');
});

test('the writer has its own window and an unconfigured one warns once', () => {
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const config = {
      agent,
      compaction: {
        fallbackWindow: 9000,
        windows: [{ ...modelSelection, tokens: 20_000 }],
        model: writer,
      },
    };
    const target = { config, agent, provider: 'Default', env: {} };
    expect(configuredCompaction(target)).toMatchObject({ window: 20_000, writerWindow: 9000 });
    configuredCompaction(target);
    expect(warning.mock.calls).toEqual([[expect.stringMatching(/Default \/ brief-model.*9000/)]]);
    warning.mockClear();
    const same = { ...target, config: { agent, compaction: { fallbackWindow: 7000 } } };
    expect(configuredCompaction(same)).toMatchObject({ window: 7000, writerWindow: 7000 });
    expect(warning).toHaveBeenCalledTimes(1);
  } finally {
    warning.mockRestore();
  }
});
