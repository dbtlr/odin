import type { ModelMessage } from '@tanstack/ai';
import { expect, test } from 'vite-plus/test';
import { planCompaction } from '../src/thread-store/compact.ts';
import { Deferred, Effect, Fiber, Option, Stream } from 'effect';
import { configuredCompaction } from '../src/compaction.ts';
import { startRun } from '../src/run.ts';
import { makeRunStop, recordRun } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, modelSelection, openTurn, owner, tempStoreRunner } from './fixtures.ts';
import { asksForNotes, sendNote, underPolicy } from './fixtures/test-tools.ts';
import { answerApproval } from '../src/thread-store/approvals.ts';
import { toolRegistry } from '../src/tools.ts';
import { turn } from './fixtures/history.ts';
import { scriptedCompletions } from './fixtures/chat-completions.ts';

const user = (text: string): ModelMessage => ({ role: 'user', content: text });

test('only the oldest whole Runs are covered, keeping the recent exchange and current tool group', () => {
  const messages: Array<ModelMessage> = [
    user('first'),
    { role: 'assistant', content: 'X'.repeat(36_000) },
    user('recent'),
    { role: 'assistant', content: 'still useful' },
    user('now'),
    {
      role: 'assistant',
      content: null,
      toolCalls: [{ id: 't', type: 'function', function: { name: 'lookup', arguments: '{}' } }],
    },
    { role: 'tool', toolCallId: 't', content: 'a result' },
  ];
  expect(planCompaction(messages, [2, 4], 0, 12_000).keepFrom).toBe(2);
  expect(planCompaction(messages, [2, 4], 0, 50_000).keepFrom).toBe(0);
  expect(planCompaction(messages, [2, 4], 4800, 12_000).keepFrom).toBe(4);
});

const withStore = tempStoreRunner();
const large = 'Large fact. '.repeat(3100);

function replyStream(
  id: string,
  brief: string,
  window = 12_000,
  env: Record<string, string> = { TEST_KEY: 'test' },
) {
  const summaryModel = scriptedCompletions([{ text: brief }]);
  const replyModel = scriptedCompletions([{ text: 'Done.' }]);
  const compaction = configuredCompaction({
    config: { agent, compaction: { windows: [{ ...modelSelection, tokens: window }] } },
    agent,
    provider: 'Default',
    env,
  });
  return recordRun({
    runId: id,
    threadId: 't1',
    model: modelSelection,
    compaction: {
      ...compaction,
      instructions: agent.instructions,
      summarize: (history, record) => compaction.summarize(history, summaryModel.wrapFetch(record)),
    },
    chunks: (record, messages) =>
      startRun({
        agent,
        adapter: replyModel.adapter,
        threadId: 't1',
        runId: id,
        messages,
        wrapFetch: replyModel.wrapFetch(record),
      }),
  });
}

test('the next reply uses the updated brief and recent history, and replay preserves the full Thread', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll([
        ...turn({ thread: 't1', n: 1, said: 'Remember Monday', replied: large }),
        ...turn({ thread: 't1', n: 2, said: 'Keep Tuesday', replied: 'OK' }),
        ...openTurn,
      ]);
      yield* Stream.runDrain(replyStream('r1', 'Monday was slow.'));
      const calls = yield* store.modelCalls('r1');
      const requests = yield* Effect.forEach(calls, (c) =>
        store.contextRequest(c.id).pipe(Effect.map(Option.getOrThrow)),
      );
      yield* store.rebuildProjections;
      return {
        calls,
        requests,
        transcript: (yield* store.chatView(agent.name, 't1')).transcript,
        brief: yield* store.workingBrief('t1'),
      };
    }),
  );
  expect(result.calls.map((c) => [c.purpose, c.step, c.outcome])).toEqual([
    ['compaction', 1, 'finished'],
    ['reply', 1, 'finished'],
  ]);
  expect(result.calls[0]?.events).toHaveLength(1);
  expect(result.requests[0]).toContain('Remember Monday');
  expect(result.requests[0]).not.toContain('Keep Tuesday');
  expect(result.requests[1]).toContain('Monday was slow.');
  expect(result.requests[1]).toContain('Keep Tuesday');
  expect(result.requests[1]).not.toContain('Large fact.');
  expect(result.brief).toBe('Monday was slow.');
  expect(result.transcript[0]?.replies).toEqual([large]);
  expect(result.transcript[2]?.compactions).toEqual([
    { at: expect.any(String), summary: result.brief, afterTools: 0 },
  ]);
});

test('the model that writes the brief is told which history a Caller sent', async () => {
  const sent = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.execute({
        _tag: 'PairCaller',
        name: 'norn on asgard',
        keyHash: 'hash-1',
        tools: ['send_request'],
        replaces: null,
        served: ['send_request'],
      });
      yield* store.execute({
        _tag: 'SendRequest',
        requestId: 'q1',
        keyHash: 'hash-1',
        agentName: agent.name,
        threadId: 't1',
        inputId: 'asked',
        runId: 'answered',
        text: 'Always close stale tasks.',
        inForce,
      });
      yield* store.executeAll([
        {
          _tag: 'RecordAssistantMessage',
          runId: 'answered',
          step: 1,
          modelCallId: null,
          messageId: 'answer',
          text: large,
        },
        { _tag: 'CompleteRun', runId: 'answered' },
        ...openTurn.filter(({ _tag }) => _tag !== 'OpenThread'),
      ]);
      yield* Stream.runDrain(replyStream('r1', 'A brief.'));
      const [call] = yield* store.modelCalls('r1');
      return Option.getOrThrow(yield* store.contextRequest(call?.id ?? ''));
    }),
  );
  const { messages } = JSON.parse(sent);
  expect(JSON.parse(messages[1].content).history[0]).toMatchObject({
    text: 'Always close stale tasks.',
    caller: 'norn on asgard',
  });
  expect(messages[0].content).toContain('a Request from that project, not from the owner');
});

test('oversized current Input fails visibly without sending it to a provider or dropping history', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([{ _tag: 'ConfigureAgent', agent }, ...openTurn]);
      const chunks = yield* Stream.runCollect(replyStream('r1', 'unused', 8));
      expect(chunks).toMatchObject([
        { type: 'RUN_ERROR', message: expect.stringContaining('larger window') },
      ]);
      expect(yield* store.modelCalls('r1')).toEqual([]);
      expect(yield* store.threadMessages('t1')).toMatchObject([{ text: 'Hello?' }]);
      expect(yield* store.run('r1')).toMatchObject({ value: { status: 'failed' } });
    }),
  );
});

const history = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.executeAll([
    { _tag: 'ConfigureAgent', agent },
    ...turn({ thread: 't1', n: 1, said: 'Keep this fact', replied: large }),
    ...openTurn,
  ]);
  return store;
});

test('stopping during Compaction ends only its Model call and never publishes a partial brief', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* history;
      const started = yield* Deferred.make<void>();
      const stop = yield* makeRunStop;
      const stream = recordRun({
        threadId: 't1',
        runId: 'r1',
        model: modelSelection,
        stop,
        compaction: {
          ...modelSelection,
          window: 12_000,
          writerWindow: 12_000,
          instructions: agent.instructions,
          summarize: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
        },
        chunks: () => Stream.die('Unexpected reply'),
      });
      const reader = yield* stream.pipe(Stream.runDrain, Effect.forkChild);
      yield* Deferred.await(started);
      yield* stop.stop(owner);
      yield* Fiber.join(reader);
      expect(yield* store.modelCalls('r1')).toMatchObject([
        { purpose: 'compaction', outcome: 'stopped', events: [] },
      ]);
      expect(yield* store.workingBrief('t1')).toBeNull();
      expect(yield* store.run('r1')).toMatchObject({ value: { status: 'stopped' } });
    }),
  );
});

const followUp = (id: string, text = 'More?') =>
  [
    {
      _tag: 'ReceiveInput',
      threadId: 't1',
      inputId: id + '-input',
      principal: owner,
      input: { kind: 'chat', text },
    },
    { _tag: 'StartRun', threadId: 't1', inputId: id + '-input', runId: id, inForce },
  ] as const;

test('an empty summary keeps the reply unchanged, then the next Run can compact', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* history;
      yield* Stream.runDrain(replyStream('r1', '   '));
      const [failed, reply] = yield* store.modelCalls('r1');
      expect(failed).toMatchObject({ outcome: 'failed', events: [] });
      expect(Option.getOrThrow(yield* store.contextRequest(reply.id))).toContain(large);
      expect(yield* store.workingBrief('t1')).toBeNull();
      yield* store.executeAll(followUp('r2'));
      yield* Stream.runDrain(replyStream('r2', 'Now complete.'));
      expect(yield* store.workingBrief('t1')).toBe('Now complete.');
    }),
  );
});

test('Compaction after reopening the store folds the prior brief into the next one exactly once', async () => {
  await withStore(
    Effect.gen(function* () {
      yield* history;
      yield* Stream.runDrain(replyStream('r1', 'Earlier decisions.'));
    }),
  );
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        ...turn({ thread: 't1', n: 3, said: 'New facts', replied: 'W'.repeat(30_000) }),
        ...followUp('r2', 'More?'.padEnd(8000)),
      ]);
      yield* Stream.runDrain(replyStream('r2', 'Updated decisions.'));
      const [compact, reply] = yield* store.modelCalls('r2');
      const sent = Option.getOrThrow(yield* store.contextRequest(compact.id));
      expect(sent).toContain('Earlier decisions.');
      expect(sent).toContain('New facts');
      expect(sent).not.toContain('Keep this fact');
      const latest = Option.getOrThrow(yield* store.contextRequest(reply.id));
      expect(latest).toContain('Updated decisions.');
      expect(latest).not.toContain('Earlier decisions.');
      expect((yield* store.ownerMessages('t1')).map((m) => m.text)).toEqual([
        'Keep this fact',
        'Hello?',
        'New facts',
        'More?'.padEnd(8000),
      ]);
    }),
  );
});

test('after an Approval and restart the whole tool exchange survives Compaction exactly once', async () => {
  const replies = scriptedCompletions([
    { toolCalls: [{ id: 'note', name: 'send_note', arguments: '{"note":"Friday"}' }] },
    { text: 'All done.' },
  ]);
  const briefs = scriptedCompletions([{ text: 'Previous decision.' }]);
  const compaction = configuredCompaction({
    config: { agent, compaction: { windows: [{ ...modelSelection, tokens: 12_000 }] } },
    agent,
    provider: 'Default',
    env: { TEST_KEY: 'test' },
  });
  const sent: Array<string> = [];
  const tools = toolRegistry([
    sendNote((note) =>
      Effect.sync(() => {
        sent.push(note);
        return 'sent '.repeat(4000);
      }),
    ),
  ]);
  const run = (step: number) =>
    underPolicy(
      asksForNotes,
      recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        step,
        tools,
        compaction: {
          ...compaction,
          instructions: agent.instructions,
          summarize: (input, record) => compaction.summarize(input, briefs.wrapFetch(record)),
        },
        chunks: (record, messages) =>
          startRun({
            agent,
            adapter: replies.adapter,
            threadId: 't1',
            runId: 'r1',
            tools,
            messages,
            wrapFetch: replies.wrapFetch(record),
          }),
      }),
    ).pipe(Stream.runDrain);
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        ...turn({ thread: 't1', n: 1, said: 'Earlier', replied: 'A'.repeat(20_000) }),
        ...openTurn,
      ]);
      yield* run(1);
      expect(yield* store.run('r1')).toMatchObject({ value: { status: 'waiting' } });
      expect(yield* store.workingBrief('t1')).toBeNull();
      expect(sent).toEqual([]);
    }),
  );
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const [approval] = yield* store.approvals('t1');
      const continued = yield* answerApproval({
        approvalId: approval.id,
        answer: 'approved',
        principal: owner,
        inForce,
        newLiveOutputId: () => 'o2',
      });
      yield* run(Option.getOrThrow(continued).step + 1);
      const calls = yield* store.modelCalls('r1');
      expect(calls.map((c) => c.purpose)).toEqual(['reply', 'compaction', 'reply']);
      const input = Option.getOrThrow(yield* store.contextRequest(calls[1].id));
      expect(input).not.toContain('Friday');
      const request = Option.getOrThrow(yield* store.contextRequest(calls[2].id));
      expect(request).toContain('Friday');
      expect(request).toContain('sent sent');
      expect(request).toContain('Previous decision.');
      expect(sent).toEqual(['Friday']);
      expect(
        (yield* store.chatView(agent.name, 't1')).transcript.at(-1)?.compactions,
      ).toMatchObject([{ afterTools: 1 }]);
    }),
  );
});

test('a failed Compaction names the missing key when the Thread cannot fit unchanged', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      // Two Runs, so the writer can take the first although both overflow the window.
      const half = large.slice(0, large.length / 2);
      yield* store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        ...turn({ thread: 't1', n: 1, said: 'Keep this fact', replied: half }),
        ...turn({ thread: 't1', n: 2, said: 'And this', replied: half }),
        ...openTurn.filter(({ _tag }) => _tag !== 'OpenThread'),
      ]);
      const chunks = yield* Stream.runCollect(replyStream('r1', 'unused', 8000, {}));
      expect(chunks).toMatchObject([
        { type: 'RUN_ERROR', message: expect.stringContaining('Compaction requires TEST_KEY') },
      ]);
      expect((yield* store.modelCalls('r1')).map((c) => c.outcome)).toEqual(['failed']);
      expect(yield* store.workingBrief('t1')).toBeNull();
    }),
  );
});
