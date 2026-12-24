import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { chat } from '@tanstack/ai-effect';
import { Deferred, Effect, Fiber, Option, Schema, Stream } from 'effect';
import { expect, test } from 'vite-plus/test';
import { startRun } from '../src/run.ts';
import { toolCallCutOff } from '../src/thread-store/decider.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { libraryAnsweredToolCall, makeRunStop, recordRun } from '../src/thread-store/record-run.ts';
import { recoverRuns } from '../src/thread-store/recovery.ts';
import type { RunStop } from '../src/thread-store/record-run.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { defineTool, offeredTools, toolRegistry, ToolError } from '../src/tools.ts';
import type { ToolRegistry } from '../src/tools.ts';
import { defaultPolicy } from '../src/policy.ts';
import type { PolicyInForce } from '../src/policy.ts';
import {
  agent,
  inForce,
  modelSelection,
  openTurn,
  owner,
  tempStoreRunner,
  toolCallIds,
} from './fixtures.ts';
import { turn as historyTurn } from './fixtures/history.ts';
import { allowConsequential, underPolicy } from './fixtures/test-tools.ts';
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
 * Starts Run r1 on Thread t1, after `history`, and records it through the tool
 * loop, the model answering `responses` in turn and each model call sent the
 * Thread's stored messages. Odin's tool call ids are `odin-call-1` and on.
 * Each Model call is `modelCall`, Odin's `startRun` by default.
 * Reads back the log, the Model calls and each request body.
 */
function loop({
  responses,
  tools,
  stop,
  maxModelCalls,
  policy = defaultPolicy,
  history = [],
  modelCall = startRun,
  consume = Stream.runCollect,
}: {
  readonly responses: ReadonlyArray<ScriptedReply>;
  readonly tools: ToolRegistry;
  readonly stop?: RunStop;
  readonly maxModelCalls?: number;
  readonly policy?: PolicyInForce;
  readonly history?: ReadonlyArray<Command>;
  readonly modelCall?: typeof startRun;
  readonly consume?: (stream: RunStream) => Effect.Effect<unknown, RunError, ThreadStore>;
}) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.executeAll([...history, ...openTurn]);
    const model = scriptedCompletions(responses);
    const bodies: Array<string> = [];
    yield* consume(
      underPolicy(
        policy,
        recordRun({
          runId: 'r1',
          threadId: 't1',
          model: modelSelection,
          tools,
          stop,
          maxModelCalls,
          newToolCallId: toolCallIds(),
          chunks: (wrapFetch) =>
            Stream.unwrap(
              Effect.map(threadModelMessages('t1'), (messages) =>
                modelCall({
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
      ),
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
      toolCalls: [{ id: 'odin-call-1', name: 'lookup_word', arguments: '{"word":"Run"}' }],
    },
    {
      _tag: 'ToolCallStarted',
      threadId: 't1',
      runId: 'r1',
      step: 2,
      toolCallId: 'odin-call-1',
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
      toolCallId: 'odin-call-1',
      outcome: 'returned',
      content: '{"word":"Run","meaning":"One execution of the agent loop."}',
      durationMs: expect.any(Number),
      nothingToReport: false,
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
          id: 'odin-call-1',
          type: 'function',
          function: { name: 'lookup_word', arguments: '{"word":"Run"}' },
        },
      ],
    },
    {
      role: 'tool',
      tool_call_id: 'odin-call-1',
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
    toolCallId: 'odin-call-2',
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
        source: 'file',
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
    tool_call_id: 'odin-call-1',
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
      toolCallId: 'odin-call-1',
      outcome: 'failed',
      content: 'No tool named delete_everything is available.',
      durationMs: null,
    },
    {
      toolCallId: 'odin-call-2',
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
      toolCallId: 'odin-call-1',
      outcome: 'cut-off',
      content: toolCallCutOff.stop,
      durationMs: null,
      nothingToReport: false,
    },
    { _tag: 'RunStopped', threadId: 't1', runId: 'r1', principal: owner },
  ]);
  expect(run).toMatchObject({ value: { status: 'stopped' } });
  // The next Run's context has a result for every tool call.
  expect(messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'odin-call-1' });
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
    toolCallId: 'odin-call-1',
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
          id: 'odin-call-1',
          name: 'lookup_word',
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          outcome: 'returned',
          durationMs: expect.any(Number),
        },
        { id: 'odin-call-2', name: 'forget_word', outcome: 'failed', durationMs: null },
      ],
    },
  ]);
  expect(view.transcript[0]?.toolCalls[1]).not.toHaveProperty('startedAt');
});

// Odin gives each tool call an id of its own, so a provider that reuses its
// ids never makes two calls look like one (docs/thread-store.md, "The tool loop").

/** Each tool call event's tag, Run and id, in log order. */
const toolCallSteps = (log: ReadonlyArray<{ readonly _tag: string }>) =>
  log.flatMap((event) =>
    'toolCallId' in event && 'runId' in event ? [[event._tag, event.runId, event.toolCallId]] : [],
  );

test('a Run whose second reply reuses the provider id of its first records and runs both calls', async () => {
  const { tool, calls: ran } = lookupTool();
  const { log, run } = await withStore(
    loop({
      responses: [
        { toolCalls: [{ ...lookupCall, arguments: '{"word":"Run"}' }] },
        { toolCalls: [{ ...lookupCall, arguments: '{"word":"Thread"}' }] },
        { text: 'Both found.' },
      ],
      tools: toolRegistry([tool]),
    }),
  );

  expect(ran).toEqual(['Run', 'Thread']);
  expect(
    log.flatMap((event) =>
      event._tag === 'AssistantMessageRecorded' ? [event.toolCalls.map(({ id }) => id)] : [],
    ),
  ).toEqual([['odin-call-1'], ['odin-call-2'], []]);
  expect(toolCallSteps(log)).toEqual([
    ['ToolCallDecided', 'r1', 'odin-call-1'],
    ['ToolCallStarted', 'r1', 'odin-call-1'],
    ['ToolCallEnded', 'r1', 'odin-call-1'],
    ['ToolCallDecided', 'r1', 'odin-call-2'],
    ['ToolCallStarted', 'r1', 'odin-call-2'],
    ['ToolCallEnded', 'r1', 'odin-call-2'],
  ]);
  expect(Option.getOrUndefined(run)).toMatchObject({ status: 'completed' });
});

test('one reply with two tool calls under the same provider id records and runs each once', async () => {
  const { tool, calls: ran } = lookupTool();
  const { log } = await withStore(
    loop({
      responses: [
        {
          toolCalls: [
            { ...lookupCall, arguments: '{"word":"a"}' },
            { ...lookupCall, arguments: '{"word":"b"}' },
          ],
        },
        { text: 'Both found.' },
      ],
      tools: toolRegistry([tool]),
    }),
  );

  expect(ran).toEqual(['a', 'b']);
  expect(log.find((event) => event._tag === 'AssistantMessageRecorded')).toMatchObject({
    toolCalls: [
      { id: 'odin-call-1', arguments: '{"word":"a"}' },
      { id: 'odin-call-2', arguments: '{"word":"b"}' },
    ],
  });
  expect(
    log.flatMap((event) =>
      event._tag === 'ToolCallEnded' ? [[event.toolCallId, event.outcome]] : [],
    ),
  ).toEqual([
    ['odin-call-1', 'returned'],
    ['odin-call-2', 'returned'],
  ]);
});

/** A read tool named `name` that takes a word and keeps the words it was called with. */
function wordTool(name: string) {
  const calls: Array<string> = [];
  const tool = defineTool({
    name,
    description: `Run ${name} on a word.`,
    toolClass: 'read',
    input: Schema.Struct({ word: Schema.String }),
    run: ({ word }) =>
      Effect.sync(() => {
        calls.push(word);
        return { word };
      }),
    approval: ({ word }) => ({
      request: `Run ${name} on “${word}”?`,
      approve: 'Run',
      deny: 'Don’t',
    }),
  });
  return { tool, calls };
}

test('two calls that share a provider id and arrive interleaved each run with their own arguments', async () => {
  const lookup = wordTool('lookup_word');
  const forget = wordTool('forget_word');
  const { log, calls, bodies } = await withStore(
    loop({
      responses: [
        {
          toolCallPieces: [
            { index: 0, id: 'call-1', name: 'lookup_word', arguments: '' },
            { index: 1, id: 'call-1', name: 'forget_word', arguments: '' },
            { index: 0, arguments: '{"word":"kept"}' },
            { index: 1, arguments: '{"word":"dropped"}' },
          ],
        },
        { text: 'Done.' },
      ],
      tools: toolRegistry([lookup.tool, forget.tool]),
    }),
  );

  expect(lookup.calls).toEqual(['kept']);
  expect(forget.calls).toEqual(['dropped']);
  expect(log.find((event) => event._tag === 'AssistantMessageRecorded')).toMatchObject({
    toolCalls: [
      { id: 'odin-call-1', name: 'lookup_word', arguments: '{"word":"kept"}' },
      { id: 'odin-call-2', name: 'forget_word', arguments: '{"word":"dropped"}' },
    ],
  });
  expect(calls[0]?.response).toEqual([
    {
      messageId: expect.any(String),
      text: '',
      toolCalls: [
        { id: 'call-1', name: 'lookup_word', arguments: '{"word":"kept"}' },
        { id: 'call-1', name: 'forget_word', arguments: '{"word":"dropped"}' },
      ],
    },
  ]);
  expect(requestOf(bodies[1]).messages.slice(-3)).toMatchObject([
    {
      role: 'assistant',
      tool_calls: [
        { id: 'odin-call-1', function: { name: 'lookup_word', arguments: '{"word":"kept"}' } },
        { id: 'odin-call-2', function: { name: 'forget_word', arguments: '{"word":"dropped"}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'odin-call-1', content: '{"word":"kept"}' },
    { role: 'tool', tool_call_id: 'odin-call-2', content: '{"word":"dropped"}' },
  ]);
});

test('two calls to one tool that share a provider id and arrive in interleaved pieces each keep their own arguments', async () => {
  const lookup = wordTool('lookup_word');
  const { log } = await withStore(
    loop({
      responses: [
        {
          toolCallPieces: [
            { index: 0, id: 'call-1', name: 'lookup_word', arguments: '{"word":' },
            { index: 1, id: 'call-1', name: 'lookup_word', arguments: '{"word":' },
            { index: 0, arguments: '"first"}' },
            { index: 1, arguments: '"second"}' },
          ],
        },
        { text: 'Done.' },
      ],
      tools: toolRegistry([lookup.tool]),
    }),
  );

  expect(lookup.calls).toEqual(['first', 'second']);
  expect(log.find((event) => event._tag === 'AssistantMessageRecorded')).toMatchObject({
    toolCalls: [
      { id: 'odin-call-1', name: 'lookup_word', arguments: '{"word":"first"}' },
      { id: 'odin-call-2', name: 'lookup_word', arguments: '{"word":"second"}' },
    ],
  });
});

test('two calls to one tool that share a provider id and arrive one after another run in the order they began, whatever order they end in', async () => {
  const lookup = wordTool('lookup_word');
  const { log } = await withStore(
    loop({
      responses: [
        {
          // The adapter ends the second call first, because it saw its place
          // first, and begins it second, because its name comes late.
          toolCallPieces: [
            { index: 1, id: 'call-1' },
            { index: 0, id: 'call-1', name: 'lookup_word', arguments: '{"word":"first"}' },
            { index: 1, name: 'lookup_word', arguments: '{"word":"second"}' },
          ],
        },
        { text: 'Done.' },
      ],
      tools: toolRegistry([lookup.tool]),
    }),
  );

  expect(lookup.calls).toEqual(['first', 'second']);
  expect(log.find((event) => event._tag === 'AssistantMessageRecorded')).toMatchObject({
    toolCalls: [
      { id: 'odin-call-1', name: 'lookup_word', arguments: '{"word":"first"}' },
      { id: 'odin-call-2', name: 'lookup_word', arguments: '{"word":"second"}' },
    ],
  });
});

// The library ends a call that sent no arguments with `{}`, which is not the
// text streamed for it. That difference is the library's tidying, not a sign
// that the calls' pieces were interleaved, so every call keeps its streamed
// text, in the order the calls began.
test.each([
  {
    name: 'another tool under the id sent no arguments',
    pieces: [
      { index: 1, id: 'call-1' },
      { index: 0, id: 'call-1', name: 'lookup_word', arguments: '{"word":"first"}' },
      { index: 1, name: 'lookup_word', arguments: '{"word":"second"}' },
      { index: 2, id: 'call-1', name: 'forget_word', arguments: '' },
    ],
    recorded: [
      { name: 'lookup_word', arguments: '{"word":"first"}' },
      { name: 'lookup_word', arguments: '{"word":"second"}' },
      { name: 'forget_word', arguments: '' },
    ],
  },
  {
    name: 'the second call to the tool sent no arguments',
    pieces: [
      { index: 1, id: 'call-1' },
      { index: 0, id: 'call-1', name: 'lookup_word', arguments: '{"word":"first"}' },
      { index: 1, name: 'lookup_word', arguments: '' },
    ],
    recorded: [
      { name: 'lookup_word', arguments: '{"word":"first"}' },
      { name: 'lookup_word', arguments: '' },
    ],
  },
])(
  'calls to one tool that share a provider id and arrive one after another keep the order they began when $name',
  async ({ pieces, recorded }) => {
    const lookup = wordTool('lookup_word');
    const forget = wordTool('forget_word');
    const { log } = await withStore(
      loop({
        responses: [{ toolCallPieces: pieces }, { text: 'Done.' }],
        tools: toolRegistry([lookup.tool, forget.tool]),
      }),
    );

    expect(log.find((event) => event._tag === 'AssistantMessageRecorded')).toMatchObject({
      toolCalls: recorded,
    });
  },
);

test('calls that share a provider id and cannot be told apart fail without running, and the other calls of the reply run', async () => {
  const lookup = wordTool('lookup_word');
  const forget = wordTool('forget_word');
  const reason =
    'This reply used one tool call id for more than one call (lookup_word, forget_word), so Odin cannot tell which arguments belong to which call and ran none of them.';
  const { log, calls, bodies, run, chunks } = await withStore(
    Effect.gen(function* () {
      const collected: Array<StreamChunk> = [];
      const result = yield* loop({
        responses: [
          {
            // With no place in the reply on either piece, the adapter takes
            // the second call for more of the first.
            toolCallPieces: [
              { id: 'call-1', name: 'lookup_word', arguments: '' },
              { id: 'call-1', name: 'forget_word', arguments: '{"word":"kept"}' },
              { index: 5, id: 'call-2', name: 'lookup_word', arguments: '{"word":"other"}' },
            ],
          },
          { text: 'One call was unclear.' },
        ],
        tools: toolRegistry([lookup.tool, forget.tool]),
        consume: (stream) =>
          Stream.runForEach(stream, (chunk) => Effect.sync(() => collected.push(chunk))),
      });
      return { ...result, chunks: collected };
    }),
  );

  expect(lookup.calls).toEqual(['other']);
  expect(forget.calls).toEqual([]);
  expect(log.find((event) => event._tag === 'AssistantMessageRecorded')).toMatchObject({
    toolCalls: [
      { id: 'odin-call-1', name: 'lookup_word', arguments: '' },
      { id: 'odin-call-2', name: 'lookup_word', arguments: '{"word":"other"}' },
    ],
  });
  expect(toolCallSteps(log)).toEqual([
    ['ToolCallEnded', 'r1', 'odin-call-1'],
    ['ToolCallDecided', 'r1', 'odin-call-2'],
    ['ToolCallStarted', 'r1', 'odin-call-2'],
    ['ToolCallEnded', 'r1', 'odin-call-2'],
  ]);
  expect(log.find((event) => event._tag === 'ToolCallEnded')).toMatchObject({
    toolCallId: 'odin-call-1',
    outcome: 'failed',
    content: reason,
    durationMs: null,
  });
  // The Model call's record keeps the text that arrived under the shared id.
  expect(calls[0]?.response).toMatchObject([
    {
      toolCalls: [
        { id: 'call-1', name: 'lookup_word', arguments: '{"word":"kept"}' },
        { id: 'call-2', name: 'lookup_word', arguments: '{"word":"other"}' },
      ],
    },
  ]);
  expect(chunks.filter(({ type }) => type === EventType.TOOL_CALL_RESULT)).toMatchObject([
    { toolCallId: 'odin-call-1', content: reason },
    { toolCallId: 'odin-call-2', content: '{"word":"other"}' },
  ]);
  expect(requestOf(bodies[1]).messages.slice(-3)).toMatchObject([
    {
      role: 'assistant',
      tool_calls: [
        { id: 'odin-call-1', function: { name: 'lookup_word', arguments: '{}' } },
        { id: 'odin-call-2', function: { name: 'lookup_word', arguments: '{"word":"other"}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'odin-call-1', content: reason },
    { role: 'tool', tool_call_id: 'odin-call-2', content: '{"word":"other"}' },
  ]);
  expect(Option.getOrUndefined(run)).toMatchObject({ status: 'completed' });
});

test.each([
  ['empty', ''],
  ['only whitespace', ' \n'],
])('a call whose argument text is %s is replayed to the model with {}', async (_name, text) => {
  const { log, bodies } = await withStore(
    loop({
      responses: [
        { toolCalls: [{ id: 'call-1', name: 'lookup_word', arguments: text }] },
        { text: 'It needs a word.' },
      ],
      tools: toolRegistry([wordTool('lookup_word').tool]),
    }),
  );

  expect(log.find((event) => event._tag === 'AssistantMessageRecorded')).toMatchObject({
    toolCalls: [{ name: 'lookup_word', arguments: text }],
  });
  expect(requestOf(bodies[1]).messages.at(-2)).toMatchObject({
    role: 'assistant',
    tool_calls: [{ function: { name: 'lookup_word', arguments: '{}' } }],
  });
});

/** A Model call whose stream ends each tool call without its tool or arguments, as another adapter may. */
const endsWithoutDetails: typeof startRun = (options) =>
  startRun(options).pipe(
    Stream.map((chunk): StreamChunk =>
      chunk.type === EventType.TOOL_CALL_END
        ? { type: chunk.type, toolCallId: chunk.toolCallId, timestamp: chunk.timestamp }
        : chunk,
    ),
  );

test('when the stream does not say what each call ended with, calls that share a provider id fail and a call with its own id runs', async () => {
  const lookup = wordTool('lookup_word');
  const { log } = await withStore(
    loop({
      responses: [
        {
          toolCalls: [
            { id: 'call-1', name: 'lookup_word', arguments: '{"word":"a"}' },
            { id: 'call-1', name: 'lookup_word', arguments: '{"word":"b"}' },
            { id: 'call-2', name: 'lookup_word', arguments: '{"word":"c"}' },
          ],
        },
        { text: 'Done.' },
      ],
      tools: toolRegistry([lookup.tool]),
      modelCall: endsWithoutDetails,
    }),
  );

  expect(lookup.calls).toEqual(['c']);
  expect(
    log.flatMap((event) =>
      event._tag === 'ToolCallEnded' ? [[event.toolCallId, event.outcome]] : [],
    ),
  ).toEqual([
    ['odin-call-1', 'failed'],
    ['odin-call-2', 'failed'],
    ['odin-call-3', 'returned'],
  ]);
});

test("the Model call's record keeps the provider's id, and the next request carries Odin's", async () => {
  const { tool } = lookupTool();
  const { calls, bodies } = await withStore(
    loop({
      responses: [{ toolCalls: [lookupCall] }, { text: 'Found.' }],
      tools: toolRegistry([tool]),
    }),
  );

  expect(calls[0]?.response).toEqual([
    { messageId: expect.any(String), text: '', toolCalls: [lookupCall] },
  ]);
  const second = requestOf(bodies[1]);
  expect(second.messages.slice(-2)).toMatchObject([
    { role: 'assistant', tool_calls: [{ id: 'odin-call-1' }] },
    { role: 'tool', tool_call_id: 'odin-call-1' },
  ]);
  expect(bodies[1]).not.toContain('"call-1"');
});

test('a reply that calls only an unknown tool records the call as failed, tells the model, and the Run goes on', async () => {
  const { tool } = lookupTool();
  const { log, calls, bodies, requests, run } = await withStore(
    loop({
      responses: [
        { toolCalls: [{ id: 'call-1', name: 'delete_everything', arguments: '{}' }] },
        { text: 'There is no such tool.' },
      ],
      tools: toolRegistry([tool]),
    }),
  );

  // One request for each Model call: the library did not answer the call and go on.
  expect(calls).toHaveLength(2);
  expect(requests).toBe(2);
  expect(log.filter(({ _tag }) => _tag === 'ToolCallEnded')).toMatchObject([
    {
      toolCallId: 'odin-call-1',
      outcome: 'failed',
      content: 'No tool named delete_everything is available.',
    },
  ]);
  expect(requestOf(bodies[1]).messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'odin-call-1',
    content: 'No tool named delete_everything is available.',
  });
  expect(Option.getOrUndefined(run)).toMatchObject({ status: 'completed' });
});

/** History from before Odin gave tool calls their own ids: the provider's id call-1 and its result. */
const historyWithProviderId = historyTurn({
  thread: 't1',
  n: 1,
  said: 'Look up Run.',
  replied: 'Found it.',
  toolCalls: [lookupCall],
});
const staleResult = '{}';

test('a call whose provider id an old result in the history has is decided and run as its own call', async () => {
  const { tool, calls: ran } = lookupTool();
  const { log, bodies, requests, chunks } = await withStore(
    Effect.gen(function* () {
      const collected: Array<StreamChunk> = [];
      const result = yield* loop({
        responses: [{ toolCalls: [lookupCall] }, { text: 'Found Run again.' }],
        tools: toolRegistry([tool]),
        history: historyWithProviderId,
        consume: (stream) =>
          Stream.runForEach(stream, (chunk) => Effect.sync(() => collected.push(chunk))),
      });
      return { ...result, chunks: collected };
    }),
  );

  const fresh = '{"word":"Run","meaning":"One execution of the agent loop."}';
  expect(ran).toEqual(['Run']);
  expect(toolCallSteps(log.filter((event) => 'runId' in event && event.runId === 'r1'))).toEqual([
    ['ToolCallDecided', 'r1', 'odin-call-1'],
    ['ToolCallStarted', 'r1', 'odin-call-1'],
    ['ToolCallEnded', 'r1', 'odin-call-1'],
  ]);
  expect(log.find((event) => event._tag === 'ToolCallEnded' && event.runId === 'r1')).toMatchObject(
    { outcome: 'returned', content: fresh },
  );
  expect(log.at(-1)).toMatchObject({ _tag: 'RunCompleted', runId: 'r1' });
  // The library's answer from the old result never reaches the live output,
  // and with one model turn it never reaches the model: the only requests are
  // Odin's two Model calls, and the second carries the tool's own result.
  expect(chunks.filter(({ type }) => type === EventType.TOOL_CALL_RESULT)).toMatchObject([
    { toolCallId: 'odin-call-1', content: fresh },
  ]);
  expect(requests).toBe(2);
  expect(requestOf(bodies[1]).messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'odin-call-1',
    content: fresh,
  });
  expect(
    requestOf(bodies[1]).messages.filter((message) =>
      JSON.stringify(message).includes(staleResult),
    ),
  ).toHaveLength(1);
});

/** A Model call that lets chat() take as many model turns as it likes, as a library that ignored Odin's limit would. */
const chatWithoutTurnLimit: typeof startRun = ({
  agent: { instructions },
  adapter,
  messages,
  threadId,
  runId,
  tools,
  wrapFetch,
}) =>
  chat({
    adapter,
    messages,
    systemPrompts: [instructions],
    stream: true,
    threadId,
    runId,
    wrapFetch,
    tools: tools === undefined ? undefined : offeredTools(tools),
  });

test('a Model call in which the library answers a tool call and goes on by itself fails the Run and records nothing of it', async () => {
  const { tool, calls: ran } = lookupTool();
  const { log, run, chunks } = await withStore(
    Effect.gen(function* () {
      const collected: Array<StreamChunk> = [];
      const result = yield* loop({
        responses: [{ toolCalls: [lookupCall] }, { text: 'Answered from an old result.' }],
        tools: toolRegistry([tool]),
        history: historyWithProviderId,
        modelCall: chatWithoutTurnLimit,
        consume: (stream) =>
          Stream.runForEach(stream, (chunk) => Effect.sync(() => collected.push(chunk))),
      });
      return { ...result, chunks: collected };
    }),
  );

  expect(ran).toEqual([]);
  const ofRun = log.filter((event) => 'runId' in event && event.runId === 'r1');
  expect(ofRun.map(({ _tag }) => _tag)).toEqual([
    'RunStarted',
    'AssistantMessageRecorded',
    'ToolCallEnded',
    'RunFailed',
  ]);
  expect(ofRun.at(-2)).toMatchObject({ toolCallId: 'odin-call-1', outcome: 'not-run' });
  expect(ofRun.at(-1)).toMatchObject({ reason: libraryAnsweredToolCall });
  expect(Option.getOrUndefined(run)).toMatchObject({ status: 'failed' });
  expect(chunks.filter(({ type }) => type === EventType.TOOL_CALL_RESULT)).toEqual([]);
  expect(chunks.filter(({ type }) => type === EventType.TEXT_MESSAGE_CONTENT)).toEqual([]);
  expect(chunks.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: libraryAnsweredToolCall,
  });
});
