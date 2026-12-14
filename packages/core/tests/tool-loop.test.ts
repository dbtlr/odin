import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { Deferred, Effect, Fiber, Option, Schema, Stream } from 'effect';
import { expect, test } from 'vite-plus/test';
import { startRun } from '../src/run.ts';
import { toolCallCutOff } from '../src/thread-store/decider.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { makeRunStop, recordRun } from '../src/thread-store/record-run.ts';
import { recoverRuns } from '../src/thread-store/recovery.ts';
import type { RunStop } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { defineTool, toolRegistry, ToolError } from '../src/tools.ts';
import type { ToolRegistry } from '../src/tools.ts';
import { defaultPolicy } from '../src/policy.ts';
import type { PolicyInForce } from '../src/policy.ts';
import { agent, inForce, modelSelection, openTurn, owner, tempStoreRunner } from './fixtures.ts';
import { allowConsequential } from './fixtures/test-tools.ts';
import { requestOf, scriptedCompletions } from './fixtures/chat-completions.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';

const withStore = tempStoreRunner();

/** A read tool that counts its calls. */
function lookupTool() {
  const calls: Array<string> = [];
  const tool = defineTool({
    name: 'lookup_word',
    description: 'Look a word up in the glossary.',
    toolClass: 'read',
    input: Schema.Struct({ word: Schema.String }),
    run: ({ word }) =>
      Effect.sync(() => {
        calls.push(word);
        return { word, meaning: 'One execution of the agent loop.' };
      }),
    approval: ({ word }) => ({
      request: `Look up “${word}”?`,
      approve: 'Look it up',
      deny: 'Don’t',
    }),
  });
  return { tool, calls };
}

/**
 * Starts Run r1 on Thread t1 and records it through the tool loop, the model
 * answering `responses` in turn and each model call sent the Thread's stored
 * messages. Reads back the log, the Model calls and each request body.
 */
function loop({
  responses,
  tools,
  stop,
  maxModelCalls,
  policy,
  consume = Stream.runCollect,
}: {
  readonly responses: ReadonlyArray<ScriptedReply>;
  readonly tools: ToolRegistry;
  readonly stop?: RunStop;
  readonly maxModelCalls?: number;
  readonly policy?: PolicyInForce;
  readonly consume?: (stream: RunStream) => Effect.Effect<unknown, RunError, ThreadStore>;
}) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.executeAll(openTurn);
    const model = scriptedCompletions(responses);
    const bodies: Array<string> = [];
    yield* consume(
      recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        tools,
        stop,
        maxModelCalls,
        policy,
        chunks: (wrapFetch) =>
          Stream.unwrap(
            Effect.map(threadModelMessages('t1'), (messages) =>
              startRun({
                agent,
                adapter: model.adapter,
                messages,
                threadId: 't1',
                runId: 'r1',
                tools,
                wrapFetch: model.wrapFetch(wrapFetch),
              }),
            ),
          ),
      }),
    );
    const calls = yield* store.modelCalls('r1');
    for (const call of calls) {
      bodies.push(Option.getOrElse(yield* store.contextRequest(call.id), () => ''));
    }
    return {
      log: (yield* store.events).map(({ event }) => event),
      calls,
      bodies,
      run: yield* store.run('r1'),
      messages: yield* store.threadMessages('t1'),
      requests: model.state.requests,
    };
  });
}

type RunStream = ReturnType<typeof recordRun>;
type RunError = Stream.Error<RunStream>;

const lookupCall = { id: 'call-1', name: 'lookup_word', arguments: '{"word":"Run"}' };

test('the loop calls a registered tool, records it with its Tool class and Principal, and answers from its result', async () => {
  const { tool, calls: ran } = lookupTool();
  const result = await withStore(
    loop({
      responses: [{ toolCalls: [lookupCall] }, { text: 'A Run is one execution of the loop.' }],
      tools: toolRegistry([tool]),
    }),
  );

  expect(ran).toEqual(['Run']);
  const steps = result.log.filter(
    ({ _tag }) =>
      _tag === 'AssistantMessageRecorded' || _tag === 'ToolCallStarted' || _tag === 'ToolCallEnded',
  );
  expect(steps).toEqual([
    {
      _tag: 'AssistantMessageRecorded',
      threadId: 't1',
      runId: 'r1',
      step: 1,
      modelCallId: result.calls[0]?.id,
      messageId: expect.any(String),
      text: '',
      toolCalls: [{ id: 'call-1', name: 'lookup_word', arguments: '{"word":"Run"}' }],
    },
    {
      _tag: 'ToolCallStarted',
      threadId: 't1',
      runId: 'r1',
      step: 2,
      toolCallId: 'call-1',
      name: 'lookup_word',
      toolClass: 'read',
      principal: owner,
      arguments: '{"word":"Run"}',
    },
    {
      _tag: 'ToolCallEnded',
      threadId: 't1',
      runId: 'r1',
      step: 3,
      toolCallId: 'call-1',
      outcome: 'returned',
      content: '{"word":"Run","meaning":"One execution of the agent loop."}',
      durationMs: expect.any(Number),
    },
    {
      _tag: 'AssistantMessageRecorded',
      threadId: 't1',
      runId: 'r1',
      step: 4,
      modelCallId: result.calls[1]?.id,
      messageId: expect.any(String),
      text: 'A Run is one execution of the loop.',
      toolCalls: [],
    },
  ]);
  expect(result.log.at(-1)).toMatchObject({ _tag: 'RunCompleted', runId: 'r1' });
  expect(result.run).toMatchObject({ value: { status: 'completed', lastStep: 4 } });
  expect(result.calls.map(({ step, outcome }) => ({ step, outcome }))).toEqual([
    { step: 1, outcome: 'finished' },
    { step: 4, outcome: 'finished' },
  ]);
  expect(result.calls[0]?.response).toEqual([
    {
      messageId: expect.any(String),
      text: '',
      toolCalls: [{ id: 'call-1', name: 'lookup_word', arguments: '{"word":"Run"}' }],
    },
  ]);
});

test('each Context holds the tools offered, and the second holds the tool call and its result', async () => {
  const { tool } = lookupTool();
  const { bodies } = await withStore(
    loop({
      responses: [{ toolCalls: [lookupCall] }, { text: 'Found.' }],
      tools: toolRegistry([tool]),
    }),
  );

  const [first, second] = bodies.map((body) => requestOf(body));
  for (const body of [first, second]) {
    expect(body?.tools).toMatchObject([{ type: 'function', function: { name: 'lookup_word' } }]);
  }
  expect(second?.messages.slice(-2)).toEqual([
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call-1',
          type: 'function',
          function: { name: 'lookup_word', arguments: '{"word":"Run"}' },
        },
      ],
    },
    {
      role: 'tool',
      tool_call_id: 'call-1',
      content: '{"word":"Run","meaning":"One execution of the agent loop."}',
    },
  ]);
});

test('a Run with no tools offers none and records only its reply', async () => {
  const { log, bodies } = await withStore(
    loop({ responses: [{ text: 'Hello from Odin.' }], tools: toolRegistry([]) }),
  );

  expect(requestOf(bodies[0])).not.toHaveProperty('tools');
  expect(log.slice(-2).map(({ _tag }) => _tag)).toEqual([
    'AssistantMessageRecorded',
    'RunCompleted',
  ]);
});

test('a Run that reaches its limit of Model calls fails and says so, and the tool calls it had not run do not run', async () => {
  const { tool, calls } = lookupTool();
  const { log, run, requests } = await withStore(
    loop({
      // A model that calls a tool every time would never end its Run.
      responses: [
        { toolCalls: [lookupCall] },
        { toolCalls: [{ ...lookupCall, id: 'call-2' }] },
        { text: 'Never asked for.' },
      ],
      tools: toolRegistry([tool]),
      maxModelCalls: 2,
    }),
  );

  expect(requests).toBe(2);
  expect(calls).toHaveLength(1);
  expect(run).toMatchObject({ value: { status: 'failed' } });
  expect(log.at(-1)).toMatchObject({
    _tag: 'RunFailed',
    reason: 'The Run made 2 Model calls without finishing, which is the most a Run may make.',
  });
  expect(log.filter(({ _tag }) => _tag === 'ToolCallEnded').at(-1)).toMatchObject({
    toolCallId: 'call-2',
    outcome: 'not-run',
  });
});

test('a Run that a restart cut off during its last allowed Model call makes no further Model call', async () => {
  const { tool } = lookupTool();
  const tools = toolRegistry([tool]);
  const at = '2026-12-14T10:00:00.000Z';
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      // What a killed process leaves: a first Model call whose tool ran, and a
      // second, the last a limit of two allows, that began and never ended.
      yield* store.startModelCall({
        id: 'c1',
        runId: 'r1',
        threadId: 't1',
        step: 1,
        purpose: 'reply',
        ...modelSelection,
        startedAt: at,
      });
      yield* store.endModelCall(
        {
          id: 'c1',
          endedAt: at,
          outcome: 'finished',
          firstChunkMs: 1,
          usage: null,
          finishReason: 'tool_calls',
          error: null,
          response: [],
        },
        [
          {
            _tag: 'RecordAssistantMessage',
            runId: 'r1',
            step: 1,
            modelCallId: 'c1',
            messageId: 'c1',
            text: '',
            toolCalls: [lookupCall],
          },
        ],
      );
      yield* store.execute({
        _tag: 'RecordPolicyTable',
        tableId: defaultPolicy.id,
        table: defaultPolicy.table,
      });
      yield* store.execute({
        _tag: 'DecideToolCall',
        runId: 'r1',
        toolCallId: 'call-1',
        toolClass: 'read',
        principal: owner,
        outcome: 'allow',
        rule: { source: 'default', row: 'owner-read' },
        tableId: defaultPolicy.id,
        raisedForUnreadableRule: false,
      });
      yield* store.execute({
        _tag: 'StartToolCall',
        runId: 'r1',
        step: 2,
        toolCallId: 'call-1',
        toolClass: 'read',
        principal: owner,
      });
      yield* store.execute({
        _tag: 'EndToolCall',
        runId: 'r1',
        step: 3,
        toolCallId: 'call-1',
        outcome: 'returned',
        content: '{}',
        durationMs: 1,
      });
      yield* store.startModelCall({
        id: 'c2',
        runId: 'r1',
        threadId: 't1',
        step: 4,
        purpose: 'reply',
        ...modelSelection,
        startedAt: at,
      });

      const [continued] = yield* recoverRuns({
        agent,
        inForce,
        newLiveOutputId: () => 'o2',
        ownRuns: new Set(),
      });
      const model = scriptedCompletions([{ text: 'Never asked for.' }]);
      const chunks = yield* recordRun({
        runId: 'r1',
        threadId: 't1',
        step: (continued?.step ?? 0) + 1,
        model: modelSelection,
        tools,
        maxModelCalls: 2,
        chunks: (wrapFetch) =>
          Stream.unwrap(
            Effect.map(threadModelMessages('t1'), (messages) =>
              startRun({
                agent,
                adapter: model.adapter,
                messages,
                threadId: 't1',
                runId: 'r1',
                tools,
                wrapFetch: model.wrapFetch(wrapFetch),
              }),
            ),
          ),
      }).pipe(Stream.runCollect);
      return {
        modelCalls: (yield* store.modelCalls('r1')).length,
        requests: model.state.requests,
        last: (yield* store.events).at(-1)?.event,
        notice: [...chunks].at(-1),
      };
    }),
  );

  expect(result.requests).toBe(0);
  expect(result.modelCalls).toBe(2);
  expect(result.last).toMatchObject({
    _tag: 'RunFailed',
    reason: 'The Run made 2 Model calls without finishing, which is the most a Run may make.',
  });
  expect(result.notice).toMatchObject({ type: EventType.RUN_ERROR });
});

test('a tool that fails is recorded with its error, which the model is sent', async () => {
  const failing = defineTool({
    name: 'lookup_word',
    description: 'Look a word up.',
    toolClass: 'read',
    input: Schema.Struct({ word: Schema.String }),
    run: () => Effect.fail(new ToolError({ message: 'The glossary is offline.' })),
    approval: () => ({ request: 'Look it up?', approve: 'Look', deny: 'Don’t' }),
  });
  const { log, bodies } = await withStore(
    loop({
      responses: [{ toolCalls: [lookupCall] }, { text: 'The glossary is offline.' }],
      tools: toolRegistry([failing]),
    }),
  );

  expect(log.find(({ _tag }) => _tag === 'ToolCallEnded')).toMatchObject({
    outcome: 'failed',
    content: 'The glossary is offline.',
    durationMs: expect.any(Number),
  });
  expect(requestOf(bodies[1]).messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'call-1',
    content: 'The glossary is offline.',
  });
  expect(log.at(-1)).toMatchObject({ _tag: 'RunCompleted' });
});

test('a call to a tool that is not registered, or with arguments that do not fit, never starts and fails', async () => {
  const { tool, calls: ran } = lookupTool();
  const { log } = await withStore(
    loop({
      responses: [
        {
          toolCalls: [
            { id: 'call-1', name: 'delete_everything', arguments: '{}' },
            { id: 'call-2', name: 'lookup_word', arguments: '{"word":7}' },
          ],
        },
        { text: 'I cannot.' },
      ],
      tools: toolRegistry([tool]),
    }),
  );

  expect(ran).toEqual([]);
  expect(log.filter(({ _tag }) => _tag === 'ToolCallStarted')).toEqual([]);
  expect(log.filter(({ _tag }) => _tag === 'ToolCallEnded')).toMatchObject([
    {
      toolCallId: 'call-1',
      outcome: 'failed',
      content: 'No tool named delete_everything is available.',
      durationMs: null,
    },
    {
      toolCallId: 'call-2',
      outcome: 'failed',
      content: expect.stringContaining('The arguments do not fit the input of lookup_word'),
      durationMs: null,
    },
  ]);
});

test('a stop while a tool runs interrupts the tool and records the call as cut off, with Run stopped', async () => {
  const started = Effect.runSync(Deferred.make<void>());
  let interrupted = false;
  const slow = defineTool({
    name: 'send_note',
    description: 'Send a note.',
    toolClass: 'consequential',
    input: Schema.Struct({ note: Schema.String }),
    run: () =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            interrupted = true;
          }),
        ),
      ),
    approval: ({ note }) => ({ request: `Send “${note}”?`, approve: 'Send', deny: 'Don’t send' }),
  });
  const stop = Effect.runSync(makeRunStop);

  const { log, run, messages } = await withStore(
    loop({
      responses: [{ toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{"note":"hi"}' }] }],
      tools: toolRegistry([slow]),
      policy: allowConsequential,
      stop,
      consume: (stream) =>
        Effect.gen(function* () {
          const reader = yield* stream.pipe(Stream.runDrain, Effect.forkChild);
          yield* Deferred.await(started);
          yield* stop.stop(owner);
          yield* Fiber.join(reader);
        }),
    }),
  );

  expect(interrupted).toBe(true);
  expect(log.slice(-2)).toEqual([
    {
      _tag: 'ToolCallEnded',
      threadId: 't1',
      runId: 'r1',
      step: 3,
      toolCallId: 'call-1',
      outcome: 'cut-off',
      content: toolCallCutOff.stop,
      durationMs: null,
    },
    { _tag: 'RunStopped', threadId: 't1', runId: 'r1', principal: owner },
  ]);
  expect(run).toMatchObject({ value: { status: 'stopped' } });
  // The next Run's context has a result for every tool call.
  expect(messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'call-1' });
});

test('the live output carries each tool call result after its call', async () => {
  const { tool } = lookupTool();
  const chunks = await withStore(
    Effect.gen(function* () {
      const collected: Array<StreamChunk> = [];
      yield* loop({
        responses: [{ toolCalls: [lookupCall] }, { text: 'Found.' }],
        tools: toolRegistry([tool]),
        consume: (stream) =>
          Stream.runForEach(stream, (chunk) => Effect.sync(() => void collected.push(chunk))),
      });
      return collected;
    }),
  );

  const types = chunks.map(({ type }) => type);
  expect(types.indexOf(EventType.TOOL_CALL_RESULT)).toBeGreaterThan(
    types.indexOf(EventType.TOOL_CALL_END),
  );
  expect(chunks.find(({ type }) => type === EventType.TOOL_CALL_RESULT)).toMatchObject({
    toolCallId: 'call-1',
    content: '{"word":"Run","meaning":"One execution of the agent loop."}',
  });
});

test('rebuilding the projections after a tool loop restores the messages and tool calls the store kept live', async () => {
  const { tool } = lookupTool();
  const [live, rebuilt] = await withStore(
    Effect.gen(function* () {
      yield* loop({
        responses: [{ toolCalls: [lookupCall] }, { text: 'Found.' }],
        tools: toolRegistry([tool]),
      });
      const store = yield* ThreadStore;
      const read = Effect.all([store.threadMessages('t1'), store.run('r1')]);
      const before = yield* read;
      yield* store.rebuildProjections;
      return [before, yield* read] as const;
    }),
  );

  expect(rebuilt).toEqual(live);
  expect(live[0].map(({ role }) => role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
});

test("the transcript lists a reply's tool calls with their outcome and time, and only replies that have text", async () => {
  const { tool } = lookupTool();
  const view = await withStore(
    Effect.gen(function* () {
      yield* loop({
        responses: [
          {
            toolCalls: [lookupCall, { id: 'call-2', name: 'forget_word', arguments: '{}' }],
          },
          { text: 'Found.' },
        ],
        tools: toolRegistry([tool]),
      });
      return yield* (yield* ThreadStore).chatView('Odin', 't1');
    }),
  );

  expect(view.transcript).toMatchObject([
    {
      status: 'completed',
      replies: ['Found.'],
      toolCalls: [
        {
          id: 'call-1',
          name: 'lookup_word',
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          outcome: 'returned',
          durationMs: expect.any(Number),
        },
        { id: 'call-2', name: 'forget_word', outcome: 'failed', durationMs: null },
      ],
    },
  ]);
  expect(view.transcript[0]?.toolCalls[1]).not.toHaveProperty('startedAt');
});
