// A model stand-in behind the OpenAI-compatible adapter Odin uses: each model
// request is answered from a script, as a Chat Completions stream, and never
// leaves the process. Requests go through the adapter's real fetch path, so a
// Model call's Context is recorded as it is for a real model. No test runner
// imports here, so a child process can load this file too.
import type { FetchWrapper } from '@tanstack/ai';
import { Effect, Schema } from 'effect';
import { textAdapterFor } from '../../src/model-adapter.ts';

/** A recorded request body's messages and tools offered, as JSON values. */
export const requestOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      messages: Schema.Array(Schema.Unknown),
      tools: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
);

/**
 * One piece of a tool call as the Chat Completions stream sends it: the call's
 * place in the reply, and whichever of its id, name and argument text the
 * piece carries.
 */
export interface ToolCallPiece {
  readonly index?: number;
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: string;
}

/**
 * One scripted answer: text, tool calls, or both. `toolCalls` sends each call
 * whole, in order. `toolCallPieces` sends each piece as its own chunk after
 * them, so a test can split a call or interleave two. `hang` streams the
 * answer and then never ends. `status` answers with that HTTP error status
 * instead.
 */
export interface ScriptedReply {
  readonly text?: string;
  readonly finishReason?: 'content_filter' | 'length';
  readonly toolCalls?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly arguments: string;
  }>;
  readonly toolCallPieces?: ReadonlyArray<ToolCallPiece>;
  readonly hang?: boolean;
  readonly status?: number;
}

function chunk(delta: unknown, finish: string | null = null) {
  return {
    id: 'completion',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}

/** `reply` as the HTTP response of a Chat Completions stream. */
export function streamOf(reply: ScriptedReply): Response {
  if (reply.status !== undefined) {
    return Response.json(
      { error: { message: 'The model stand-in refused the request.' } },
      { status: reply.status },
    );
  }
  const toolCalls = [
    ...(reply.toolCalls ?? []).map((call, index) => ({ index, ...call })),
    ...(reply.toolCallPieces ?? []),
  ];
  const deltas = [
    ...(reply.text === undefined ? [] : [chunk({ role: 'assistant', content: reply.text })]),
    ...toolCalls.map(({ index, id, name, arguments: text }) =>
      chunk({
        tool_calls: [
          {
            ...(index !== undefined && { index }),
            ...(id !== undefined && { id, type: 'function' }),
            function: {
              ...(name !== undefined && { name }),
              ...(text !== undefined && { arguments: text }),
            },
          },
        ],
      }),
    ),
  ];
  const events = deltas.map((delta) => `data: ${JSON.stringify(delta)}\n\n`).join('');
  if (reply.hang === true) {
    const encoded = new TextEncoder().encode(events);
    return new Response(
      new ReadableStream({
        start: (controller) => controller.enqueue(encoded),
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }
  const finish = `data: ${JSON.stringify(chunk({}, reply.finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop')))}\n\n`;
  return new Response(`${events}${finish}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/**
 * The adapter, and the `wrapFetch` to give `chat()`: it passes each request
 * through `record`, as Odin's recording does, and answers it from `replies`
 * in turn. `requests` counts the requests answered.
 */
export function scriptedCompletions(replies: ReadonlyArray<ScriptedReply>) {
  const state = { requests: 0 };
  const answer: FetchWrapper = () => async () => {
    const reply = replies[state.requests];
    state.requests += 1;
    if (reply === undefined) {
      throw new Error('The model stand-in has no more replies.');
    }
    return streamOf(reply);
  };
  return {
    state,
    // The adapter Odin builds for a configured model, so a test sees its options.
    adapter: Effect.runSync(
      textAdapterFor({
        model: {
          provider: 'openai-compatible',
          baseURL: 'https://models.example/v1',
          model: 'test-model',
          apiKeyEnv: 'TEST_MODEL_KEY',
        },
        env: { TEST_MODEL_KEY: 'test' },
      }),
    ),
    wrapFetch:
      (record: FetchWrapper): FetchWrapper =>
      (base) =>
        record(answer(base)),
  };
}
