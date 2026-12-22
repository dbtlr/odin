// The TanStack AI behaviors Odin's tool loop relies on, checked against model
// stand-ins. Each test's name says which behavior it guards, so a
// library release that changes one fails here first.
import {
  chat,
  maxIterations,
  readInterruptBinding,
  toolDefinition,
  validateInterruptResumeBatch,
} from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { fakeText } from '@tanstack/ai/testing';
import { toolSchema } from '@tanstack/ai-effect';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { Schema } from 'effect';
import { expect, test } from 'vite-plus/test';

const lookupDefinition = toolDefinition({
  name: 'lookup',
  description: 'Look a word up.',
  inputSchema: toolSchema(Schema.Struct({ word: Schema.String })),
});
const writeDefinition = toolDefinition({
  name: 'write',
  description: 'Write a note.',
  inputSchema: toolSchema(Schema.Struct({ note: Schema.String })),
});

async function collect(stream: AsyncIterable<StreamChunk>): Promise<Array<StreamChunk>> {
  const chunks: Array<StreamChunk> = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

const types = (chunks: ReadonlyArray<StreamChunk>): Array<string> => chunks.map(({ type }) => type);
const results = (chunks: ReadonlyArray<StreamChunk>) =>
  chunks.flatMap((chunk) =>
    chunk.type === 'TOOL_CALL_RESULT' ? [{ id: chunk.toolCallId, content: chunk.content }] : [],
  );

/** One model turn that calls `lookup` and then `write`. */
const twoCalls = {
  toolCalls: [
    { name: 'lookup', input: { word: 'odin' }, id: 'call-lookup' },
    { name: 'write', input: { note: 'hi' }, id: 'call-write' },
  ],
};

/** Server tools that count how often each one runs. */
function countedTools() {
  const runs = { lookup: 0, write: 0 };
  return {
    runs,
    lookup: lookupDefinition.server(async () => {
      runs.lookup += 1;
      return { found: true };
    }),
    write: writeDefinition.server(async () => {
      runs.write += 1;
      return { written: true };
    }),
  };
}

// Check 1: through public hooks, one tool call can be held back without a
// result while the loop stops cleanly before the next model call. It does not
// hold: each hook either gives the call a result or ends the run.

test('check 1 does not hold: a guard that skips a call gives the model a result for it', async () => {
  const model = fakeText();
  model.setResponses([twoCalls, { text: 'Done.' }]);
  const tools = countedTools();

  const chunks = await collect(
    chat({
      adapter: model,
      messages: [{ role: 'user', content: 'Note it.' }],
      threadId: 't1',
      tools: [tools.lookup, tools.write],
      middleware: [
        {
          onGuardToolCall: (_context, call) =>
            call.toolName === 'write' ? { type: 'skip', result: null } : undefined,
        },
      ],
    }),
  );

  expect(tools.runs).toEqual({ lookup: 1, write: 0 });
  expect(results(chunks)).toEqual([
    { id: 'call-lookup', content: '{"found":true}' },
    { id: 'call-write', content: 'null' },
  ]);
  // The skipped call's result went to the model in a second model call.
  expect(model.state.callCount).toBe(2);
});

test('check 1 does not hold: a guard that aborts ends the run with no terminal chunk and drops the result of a call that ran', async () => {
  const model = fakeText();
  model.setResponses([twoCalls, { text: 'Done.' }]);
  const tools = countedTools();
  const ends: Array<string> = [];

  const chunks = await collect(
    chat({
      adapter: model,
      messages: [{ role: 'user', content: 'Note it.' }],
      threadId: 't1',
      tools: [tools.lookup, tools.write],
      middleware: [
        {
          onGuardToolCall: (_context, call) =>
            call.toolName === 'write' ? { type: 'abort', reason: 'held back' } : undefined,
          onAbort: () => void ends.push('abort'),
          onFinish: () => void ends.push('finish'),
          onError: () => void ends.push('error'),
        },
      ],
    }),
  );

  expect(tools.runs).toEqual({ lookup: 1, write: 0 });
  expect(ends).toEqual(['abort']);
  expect(results(chunks)).toEqual([]);
  expect(types(chunks).at(-1)).toBe('TOOL_CALL_END');
  expect(model.state.callCount).toBe(1);
});

test('check 1 does not hold: onShouldContinue stops the loop only after every call of the turn has a result', async () => {
  const model = fakeText();
  model.setResponses([twoCalls, { text: 'Done.' }]);
  const tools = countedTools();

  const chunks = await collect(
    chat({
      adapter: model,
      messages: [{ role: 'user', content: 'Note it.' }],
      threadId: 't1',
      tools: [tools.lookup, tools.write],
      middleware: [{ onShouldContinue: () => false }],
    }),
  );

  expect(model.state.callCount).toBe(1);
  expect(tools.runs).toEqual({ lookup: 1, write: 1 });
  expect(results(chunks).map(({ id }) => id)).toEqual(['call-lookup', 'call-write']);
});

test('check 1, what holds per tool: a tool handed over without an implementation is held back with no result, and the loop stops before the next model call', async () => {
  const model = fakeText();
  model.setResponses([twoCalls, { text: 'Done.' }]);

  const chunks = await collect(
    chat({
      adapter: model,
      messages: [{ role: 'user', content: 'Note it.' }],
      threadId: 't1',
      tools: [lookupDefinition, writeDefinition],
    }),
  );

  expect(model.state.callCount).toBe(1);
  expect(results(chunks)).toEqual([]);
  expect(chunks.filter((chunk) => chunk.type === 'TOOL_CALL_END')).toMatchObject([
    { toolCallId: 'call-lookup', input: { word: 'odin' } },
    { toolCallId: 'call-write', input: { note: 'hi' } },
  ]);
  expect(chunks.at(-1)).toMatchObject({
    type: 'RUN_FINISHED',
    metadata: { tanstack: { finishReason: 'tool_calls' } },
  });
});

test('check 1, what holds per tool: a chat() given tool calls and their results in its history calls the model once', async () => {
  const model = fakeText();
  model.setResponses([{ text: 'It means the Allfather.' }, { text: 'A second call.' }]);

  const chunks = await collect(
    chat({
      adapter: model,
      messages: [
        { role: 'user', content: 'Look it up.' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call-lookup',
              type: 'function',
              function: { name: 'lookup', arguments: '{"word":"odin"}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call-lookup', content: '{"found":true}' },
      ],
      threadId: 't1',
      tools: [lookupDefinition],
    }),
  );

  expect(model.state.callCount).toBe(1);
  expect(results(chunks)).toEqual([]);
  expect(chunks.at(-1)).toMatchObject({
    type: 'RUN_FINISHED',
    metadata: { tanstack: { finishReason: 'stop' } },
  });
});

test('chat() takes a tool result in its input as the answer to a later call with the same id', async () => {
  // Why Odin gives each tool call an id of its own: a model that reuses an id
  // would otherwise be answered from history, inside the same chat().
  const model = fakeText();
  model.setResponses([
    { toolCalls: [{ name: 'lookup', input: { word: 'thor' }, id: 'call-lookup' }] },
    { text: 'Answered from the old result.' },
  ]);

  const chunks = await collect(
    chat({
      adapter: model,
      messages: [
        { role: 'user', content: 'Look it up.' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call-lookup',
              type: 'function',
              function: { name: 'lookup', arguments: '{"word":"odin"}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call-lookup', content: '{"found":"odin"}' },
        { role: 'assistant', content: 'Found it.' },
        { role: 'user', content: 'Now look up thor.' },
      ],
      threadId: 't1',
      tools: [lookupDefinition],
    }),
  );

  expect(model.state.callCount).toBe(2);
  expect(results(chunks)).toEqual([{ id: 'call-lookup', content: '{"found":"odin"}' }]);
  expect(chunks.filter((chunk) => chunk.type === 'RUN_FINISHED')).toHaveLength(2);
});

/**
 * One chat() limited to one model turn, as Odin's Model call is (run.ts), in
 * which the model makes `toolCall`. Answers the requests the model received and
 * the chunks after the turn's RUN_FINISHED.
 */
async function oneTurnOf(
  toolCall: { name: string; input: unknown; id: string },
  messages: Parameters<typeof chat>[0]['messages'],
) {
  const model = fakeText();
  model.setResponses([{ toolCalls: [toolCall] }, { text: 'A second turn.' }]);
  const chunks = await collect(
    chat({
      adapter: model,
      messages,
      threadId: 't1',
      tools: [lookupDefinition],
      agentLoopStrategy: maxIterations(1),
    }),
  );
  const finished = chunks.findIndex((chunk) => chunk.type === 'RUN_FINISHED');
  return { requests: model.state.callCount, after: chunks.slice(finished + 1) };
}

test('with one model turn allowed, chat() makes no second model request after it answers a tool call itself', async () => {
  // What follows the turn's RUN_FINISHED is the library's own answer to a call
  // and a closing RUN_FINISHED that says the loop stopped, never a second turn.

  // A call to a tool chat() was not offered.
  const unknown = await oneTurnOf({ name: 'forget', input: {}, id: 'call-1' }, [
    { role: 'user', content: 'Forget it.' },
  ]);
  // A call whose id a tool result in the input already has.
  const reused = await oneTurnOf({ name: 'lookup', input: { word: 'thor' }, id: 'call-lookup' }, [
    { role: 'user', content: 'Look it up.' },
    {
      role: 'assistant',
      content: null,
      toolCalls: [
        {
          id: 'call-lookup',
          type: 'function',
          function: { name: 'lookup', arguments: '{"word":"odin"}' },
        },
      ],
    },
    { role: 'tool', toolCallId: 'call-lookup', content: '{"found":"odin"}' },
    { role: 'user', content: 'Now look up thor.' },
  ]);

  for (const { requests, after } of [unknown, reused]) {
    expect(requests).toBe(1);
    expect(after).toMatchObject([
      { type: 'TOOL_CALL_RESULT' },
      { type: 'RUN_FINISHED', metadata: { tanstack: { loopStopped: true } } },
    ]);
  }
});

// Check 2: a multi-turn chat() gives a reliable signal that each model turn
// finished cleanly. It holds, through the OpenAI-compatible adapter Odin uses.

/** A Chat Completions stream: each chunk as one Server-Sent Event, ending with [DONE] when `done`. */
function completionStream(deltas: ReadonlyArray<unknown>, done: boolean): Response {
  const events = deltas.map((delta) => `data: ${JSON.stringify(delta)}\n\n`).join('');
  return new Response(events + (done ? 'data: [DONE]\n\n' : ''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** One Chat Completions chunk with `delta`, and `finish` as its finish reason. */
function completionChunk(delta: unknown, finish: string | null = null) {
  return {
    id: 'completion',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}

const lookupCall = {
  role: 'assistant',
  tool_calls: [
    {
      index: 0,
      id: 'call-lookup',
      type: 'function',
      function: { name: 'lookup', arguments: '{"word":"odin"}' },
    },
  ],
};

/** Runs chat() through the OpenAI-compatible adapter against one scripted response per model call. */
async function chatCompletions(responses: ReadonlyArray<() => Response>) {
  let calls = 0;
  let lookups = 0;
  const lookup = lookupDefinition.server(async () => {
    lookups += 1;
    return { found: true };
  });
  const chunks = await collect(
    chat({
      adapter: openaiCompatibleText('test-model', {
        baseURL: 'https://models.example/v1',
        apiKey: 'test',
        api: 'chat-completions',
      }),
      messages: [{ role: 'user', content: 'Look it up.' }],
      threadId: 't1',
      tools: [lookup],
      wrapFetch: () => async () => {
        const response = responses[calls];
        calls += 1;
        if (response === undefined) {
          throw new Error('The model stand-in has no more responses.');
        }
        return response();
      },
    }),
  );
  return { chunks, calls, lookups };
}

test('check 2 holds: each model turn that finishes cleanly ends with its own RUN_FINISHED, before its tools run', async () => {
  const { chunks, calls } = await chatCompletions([
    () => completionStream([completionChunk(lookupCall), completionChunk({}, 'tool_calls')], true),
    () =>
      completionStream(
        [completionChunk({ role: 'assistant', content: 'Found.' }), completionChunk({}, 'stop')],
        true,
      ),
  ]);

  expect(calls).toBe(2);
  expect(
    chunks.flatMap((chunk) =>
      chunk.type === 'RUN_FINISHED' || chunk.type === 'TOOL_CALL_RESULT' ? [chunk.type] : [],
    ),
  ).toEqual(['RUN_FINISHED', 'TOOL_CALL_RESULT', 'RUN_FINISHED']);
  expect(
    chunks.flatMap((chunk) =>
      chunk.type === 'RUN_FINISHED' ? [chunk.metadata?.tanstack?.finishReason] : [],
    ),
  ).toEqual(['tool_calls', 'stop']);
});

test('check 2 holds: a later turn whose stream breaks ends its message, then reports RUN_ERROR with no RUN_FINISHED', async () => {
  const { chunks, calls } = await chatCompletions([
    () => completionStream([completionChunk(lookupCall), completionChunk({}, 'tool_calls')], true),
    () => completionStream([completionChunk({ role: 'assistant', content: 'Fou' })], false),
  ]);

  expect(calls).toBe(2);
  const afterResult = types(chunks).slice(types(chunks).indexOf('TOOL_CALL_RESULT') + 1);
  expect(afterResult).toEqual([
    'TEXT_MESSAGE_START',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_END',
    'RUN_ERROR',
  ]);
});

test('check 2 holds: a turn whose stream breaks after a tool call reports RUN_ERROR, and its tool does not run', async () => {
  const { chunks, calls, lookups } = await chatCompletions([
    () => completionStream([completionChunk(lookupCall)], false),
  ]);

  expect(calls).toBe(1);
  expect(lookups).toBe(0);
  expect(types(chunks).at(-1)).toBe('RUN_ERROR');
  expect(types(chunks)).not.toContain('RUN_FINISHED');
});

// What a tool call's end says through the OpenAI-compatible adapter. Odin
// tells calls that share a provider id apart by it (docs/thread-store.md, "The
// tool loop").

/** One Chat Completions chunk with one piece of a tool call. */
function toolCallPiece(piece: {
  readonly index?: number;
  readonly id?: string;
  readonly name?: string;
  readonly arguments: string;
}) {
  const { index, id, name } = piece;
  return completionChunk({
    tool_calls: [
      {
        ...(index !== undefined && { index }),
        ...(id !== undefined && { id, type: 'function' }),
        function: { ...(name !== undefined && { name }), arguments: piece.arguments },
      },
    ],
  });
}

/** The tool call chunks of one model turn that streams `pieces`: each one's type, id, tool and text. */
async function toolCallChunks(pieces: ReadonlyArray<Parameters<typeof toolCallPiece>[0]>) {
  const chunks = await collect(
    chat({
      adapter: openaiCompatibleText('test-model', {
        baseURL: 'https://models.example/v1',
        apiKey: 'test',
        api: 'chat-completions',
      }),
      messages: [{ role: 'user', content: 'Look it up and write it down.' }],
      threadId: 't1',
      tools: [lookupDefinition, writeDefinition],
      agentLoopStrategy: maxIterations(1),
      wrapFetch: () => async () =>
        completionStream([...pieces.map(toolCallPiece), completionChunk({}, 'tool_calls')], true),
    }),
  );
  return chunks.flatMap((chunk) => {
    switch (chunk.type) {
      case 'TOOL_CALL_START':
        return [[chunk.type, chunk.toolCallId, chunk.toolCallName]];
      case 'TOOL_CALL_ARGS':
        return [[chunk.type, chunk.toolCallId, chunk.delta]];
      case 'TOOL_CALL_END': {
        const { toolCallName, args } = chunk.metadata?.['tanstack'] ?? {};
        return [[chunk.type, chunk.toolCallId, toolCallName, args]];
      }
      default:
        return [];
    }
  });
}

test("a tool call's end carries its own tool and whole arguments, while its argument chunks carry only the provider's id", async () => {
  const chunks = await toolCallChunks([
    { index: 0, id: 'call-0', name: 'lookup', arguments: '' },
    { index: 1, id: 'call-0', name: 'write', arguments: '' },
    { index: 0, arguments: '{"word":' },
    { index: 1, arguments: '{"note":"hi"}' },
    { index: 0, arguments: '"odin"}' },
  ]);

  expect(chunks).toEqual([
    ['TOOL_CALL_START', 'call-0', 'lookup'],
    ['TOOL_CALL_START', 'call-0', 'write'],
    ['TOOL_CALL_ARGS', 'call-0', '{"word":'],
    ['TOOL_CALL_ARGS', 'call-0', '{"note":"hi"}'],
    ['TOOL_CALL_ARGS', 'call-0', '"odin"}'],
    ['TOOL_CALL_END', 'call-0', 'lookup', '{"word":"odin"}'],
    ['TOOL_CALL_END', 'call-0', 'write', '{"note":"hi"}'],
  ]);
});

test('two calls that share an id and state no place in the reply are merged: one start for the first tool, one end for the second with both arguments', async () => {
  const chunks = await toolCallChunks([
    { id: 'call-0', name: 'lookup', arguments: '{"word":"odin"}' },
    { id: 'call-0', name: 'write', arguments: '{"note":"hi"}' },
  ]);

  expect(chunks).toEqual([
    ['TOOL_CALL_START', 'call-0', 'lookup'],
    ['TOOL_CALL_ARGS', 'call-0', '{"word":"odin"}'],
    ['TOOL_CALL_ARGS', 'call-0', '{"note":"hi"}'],
    ['TOOL_CALL_END', 'call-0', 'write', '{"word":"odin"}{"note":"hi"}'],
  ]);
});

test("a tool call's end tidies its arguments, so they are not always the text the model sent", async () => {
  const chunks = await toolCallChunks([
    { index: 0, id: 'call-0', name: 'lookup', arguments: '' },
    { index: 1, id: 'call-1', name: 'write', arguments: '"hi"' },
  ]);

  expect(chunks.filter(([type]) => type !== 'TOOL_CALL_START')).toEqual([
    ['TOOL_CALL_ARGS', 'call-1', '"hi"'],
    ['TOOL_CALL_END', 'call-0', 'lookup', '{}'],
    ['TOOL_CALL_END', 'call-1', 'write', '{}'],
  ]);
});

// Check 3: the library's interrupt and resume protocol can be made durable
// from its public exports alone. It holds: a paused call continues in a new
// chat(), with a new adapter, from stored JSON.

const approvedWriteDefinition = toolDefinition({
  name: 'write',
  description: 'Write a note.',
  // A JSON Schema: the approval's response schema is built from it.
  inputSchema: {
    type: 'object',
    properties: { note: { type: 'string' } },
    required: ['note'],
  },
  needsApproval: true,
});

test('check 3 holds: a call paused for approval continues in a fresh chat() from stored JSON alone', async () => {
  let writes = 0;
  const write = approvedWriteDefinition.server(async () => {
    writes += 1;
    return { written: true };
  });
  const first = fakeText();
  first.setResponses([{ toolCalls: [{ name: 'write', input: { note: 'hi' }, id: 'call-write' }] }]);
  const paused = await collect(
    chat({
      adapter: first,
      messages: [{ role: 'user', content: 'Note it.' }],
      threadId: 't1',
      runId: 'r1',
      tools: [write],
    }),
  );
  const stored = JSON.stringify({
    finished: paused.findLast((chunk) => chunk.type === 'RUN_FINISHED'),
    snapshot: paused.findLast((chunk) => chunk.type === 'MESSAGES_SNAPSHOT'),
  });
  expect(writes).toBe(0);

  // Everything below reads only `stored`, as a new process would.
  const { finished, snapshot } = JSON.parse(stored);
  const [descriptor] = finished.outcome.interrupts;
  const binding = readInterruptBinding(descriptor);
  expect(binding).toMatchObject({ kind: 'tool-approval', toolCallId: 'call-write' });
  const resume = [
    { interruptId: descriptor.id, status: 'resolved' as const, payload: { approved: true } },
  ];
  const validated = await validateInterruptResumeBatch({
    threadId: 't1',
    interruptedRunId: 'r1',
    generation: 0,
    // The stored descriptor is the record's payload: it carries the response schema.
    pending: [{ interruptId: descriptor.id, payload: descriptor, binding: binding! }],
    resume,
    tools: [write],
  });
  expect(validated.errors).toEqual([]);
  const second = fakeText();
  second.setResponses([{ text: 'Written.' }]);
  const continued = await collect(
    chat({
      adapter: second,
      messages: snapshot.messages,
      threadId: 't1',
      runId: 'r2',
      parentRunId: 'r1',
      resume,
      tools: [write],
    }),
  );

  expect(writes).toBe(1);
  expect(results(continued)).toEqual([{ id: 'call-write', content: '{"written":true}' }]);
  expect(continued.at(-1)).toMatchObject({ type: 'RUN_FINISHED', runId: 'r2' });
});

test('check 3 caveat: an approval cannot be built for a tool whose input schema comes from toolSchema of @tanstack/ai-effect', async () => {
  const model = fakeText();
  model.setResponses([{ toolCalls: [{ name: 'write', input: { note: 'hi' } }] }]);
  const write = toolDefinition({
    name: 'write',
    description: 'Write a note.',
    inputSchema: toolSchema(Schema.Struct({ note: Schema.String })),
    needsApproval: true,
  }).server(async () => ({ written: true }));

  await expect(
    collect(
      chat({
        adapter: model,
        messages: [{ role: 'user', content: 'Note it.' }],
        threadId: 't1',
        tools: [write],
      }),
    ),
  ).rejects.toThrow('Expected a supported SchemaInput.');
});

// Check 5: structured output through the OpenAI-compatible adapter, which the
// Judge's verdict relies on (docs/thread-store.md, "The Judge").

const verdictSchema = toolSchema(
  Schema.Struct({ verdict: Schema.Literals(['run', 'ask']), reason: Schema.String }),
);

/** Runs one structured chat() against `response`, and answers its chunks and the request bodies sent. */
async function structuredChat(response: () => Response) {
  const bodies: Array<string> = [];
  const chunks = await collect(
    chat({
      adapter: openaiCompatibleText('test-model', {
        baseURL: 'https://models.example/v1',
        apiKey: 'test',
        api: 'chat-completions',
      }),
      messages: [{ role: 'user', content: 'Judge it.' }],
      systemPrompts: ['Answer with a verdict.'],
      threadId: 't1',
      outputSchema: verdictSchema,
      stream: true,
      agentLoopStrategy: maxIterations(1),
      wrapFetch: () => async (_input, init) => {
        bodies.push(String(init?.body));
        return response();
      },
    }),
  );
  return { chunks, bodies };
}

test('check 5 holds: structured output through the OpenAI-compatible adapter is one request with a strict JSON Schema response format, seen by wrapFetch, streamed as text', async () => {
  const { chunks, bodies } = await structuredChat(() =>
    completionStream(
      [
        completionChunk({ role: 'assistant', content: '{"verdict":"run",' }),
        completionChunk({ content: '"reason":"ok"}' }),
        completionChunk({}, 'stop'),
      ],
      true,
    ),
  );

  expect(bodies).toHaveLength(1);
  expect(JSON.parse(bodies[0])).toMatchObject({
    messages: [
      { role: 'system', content: 'Answer with a verdict.' },
      { role: 'user', content: 'Judge it.' },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        strict: true,
        schema: {
          type: 'object',
          required: ['verdict', 'reason'],
          additionalProperties: false,
        },
      },
    },
  });
  expect(JSON.parse(bodies[0])).not.toHaveProperty('tools');
  expect(
    chunks
      .flatMap((chunk) => (chunk.type === 'TEXT_MESSAGE_CONTENT' ? [chunk.delta] : []))
      .join(''),
  ).toBe('{"verdict":"run","reason":"ok"}');
  expect(chunks.at(-1)).toMatchObject({ type: 'RUN_FINISHED' });
});

test('check 5 holds: an answer that is not JSON streams its text and then ends in RUN_ERROR, with no RUN_FINISHED', async () => {
  const { chunks } = await structuredChat(() =>
    completionStream(
      [
        completionChunk({ role: 'assistant', content: 'Sure, run it.' }),
        completionChunk({}, 'stop'),
      ],
      true,
    ),
  );

  expect(
    chunks.flatMap((chunk) => (chunk.type === 'TEXT_MESSAGE_CONTENT' ? [chunk.delta] : [])),
  ).toEqual(['Sure, run it.']);
  expect(chunks.at(-1)).toMatchObject({ type: 'RUN_ERROR' });
  expect(types(chunks)).not.toContain('RUN_FINISHED');
});
