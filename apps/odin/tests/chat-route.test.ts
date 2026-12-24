import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import {
  ThreadStore,
  defaultPolicy,
  policyFileDiffers,
  savePolicy,
  threadStoreLayer,
} from '@odin/core';
import type { AttachmentInput, Command } from '@odin/core';
import { Effect, Option, Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const instructions = 'You are Odin. Answer briefly.';
const replyParts = ['Hello ', 'from Odin.'];

const ModelRequestBody = Schema.fromJsonString(
  Schema.Struct({
    messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
  }),
);
const decodeModelRequestBody = Schema.decodeUnknownSync(ModelRequestBody);

const SseEvent = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    delta: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
  }),
);
const decodeSseEvent = Schema.decodeUnknownSync(SseEvent);

interface ModelRequest {
  readonly authorization: string | undefined;
  /** The request body exactly as the stand-in received it. */
  readonly raw: string;
  readonly body: typeof ModelRequestBody.Type;
  /** Whether Odin closed the request before the model finished its reply. */
  aborted: boolean;
}

interface ChunkDelta {
  readonly role?: 'assistant';
  readonly content?: string;
  readonly tool_calls?: ReadonlyArray<{
    readonly index: number;
    readonly id: string;
    readonly type: 'function';
    readonly function: { readonly name: string; readonly arguments: string };
  }>;
}

/** A tool call the next model reply makes instead of answering. */
interface ScriptedToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

/** The tool calls of the next model replies, in arrival order; a reply with none answers in text. */
const scriptedToolCalls: Array<ScriptedToolCall | undefined> = [];

const modelRequests: Array<ModelRequest> = [];
let model: Server;
let app: ViteDevServer;
let configDirectory: string;
let modelPort: number;

/** One Chat Completions stream chunk, framed as a Server-Sent Event. */
function completionChunk(delta: ChunkDelta, finishReason: 'stop' | 'tool_calls' | null): string {
  const chunk = {
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/** Where a held reply waits: before it answers at all, or after its first part. */
type HoldPoint = 'before answering' | 'after first part';

/** Gates for the next model replies, in arrival order. */
const replyGates: Array<{ readonly gate: Promise<void>; readonly at: HoldPoint }> = [];

/** A held reply's release, set by its gate's Promise executor. */
interface HeldReply {
  release?: () => void;
}

/**
 * Makes the next model reply stop, by default after its first part, until the
 * returned function is called, so a test can act while a Run is in progress.
 */
function holdNextReply(at: HoldPoint = 'after first part'): () => void {
  const held: HeldReply = {};
  replyGates.push({
    gate: new Promise<void>((resolve) => {
      held.release = resolve;
    }),
    at,
  });
  const { release } = held;
  if (release === undefined) {
    throw new Error('A Promise executor runs before its constructor returns');
  }
  heldReplyReleases.push(release);
  return release;
}

/** Every hold's release, so a test that fails part way does not leave a model reply open. */
const heldReplyReleases: Array<() => void> = [];

afterEach(() => {
  for (const release of heldReplyReleases.splice(0)) {
    release();
  }
  replyGates.length = 0;
  scriptedToolCalls.length = 0;
});

/**
 * A fake model endpoint that streams `replyParts` in the Chat Completions
 * format, holding a reply after its first part when a test asked for that.
 */
function startFakeModel(): Promise<{ server: Server; port: number }> {
  const server = createHttpServer((request, response) => {
    void readBody(request).then(async (body) => {
      const received: ModelRequest = {
        authorization: request.headers.authorization,
        raw: body,
        body: decodeModelRequestBody(body),
        aborted: false,
      };
      modelRequests.push(received);
      response.on('close', () => {
        received.aborted = !response.writableFinished;
      });
      if (body.includes('Condense the shared memory profile')) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(
          completionChunk(
            { role: 'assistant', content: '{"profile":"I prefer concise reports."}' },
            null,
          ),
        );
        response.write(completionChunk({}, 'stop'));
        response.end('data: [DONE]\n\n');
        return;
      }
      const held = replyGates.shift();
      if (held?.at === 'before answering') {
        await held.gate;
      }
      const toolCall = scriptedToolCalls.shift();
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(completionChunk({ role: 'assistant', content: '' }, null));
      if (toolCall !== undefined) {
        response.write(
          completionChunk(
            {
              tool_calls: [
                {
                  index: 0,
                  id: toolCall.id,
                  type: 'function',
                  function: { name: toolCall.name, arguments: toolCall.arguments },
                },
              ],
            },
            null,
          ),
        );
        response.write(completionChunk({}, 'tool_calls'));
        response.end('data: [DONE]\n\n');
        return;
      }
      for (const [index, part] of replyParts.entries()) {
        response.write(completionChunk({ content: part }, null));
        if (index === 0 && held?.at === 'after first part') {
          await held.gate;
        }
      }
      response.write(completionChunk({}, 'stop'));
      // The usage chunk that `stream_options.include_usage` asks for.
      response.write(
        `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'test-model', choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } })}\n\n`,
      );
      response.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('The fake model is not listening on a TCP port');
      }
      resolve({ server, port: address.port });
    });
  });
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

beforeAll(async () => {
  const fake = await startFakeModel();
  model = fake.server;
  const { port } = fake;
  modelPort = port;
  configDirectory = await mkdtemp(join(tmpdir(), 'odin-chat-route-'));
  const configFile = join(configDirectory, 'odin.config.json');
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions,
        model: {
          provider: 'openai-compatible',
          baseURL: `http://127.0.0.1:${port}/v1`,
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
      },
      compaction: { windows: [{ provider: 'Default', model: 'test-model', tokens: 32_000 }] },
      store: { file: join(configDirectory, 'odin.db') },
    }),
  );
  process.env['ODIN_CONFIG'] = configFile;
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';

  app = await startApp();
});

/** Starts the Odin app on a free port. */
async function startApp(): Promise<ViteDevServer> {
  const server = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await server.listen();
  return server;
}

/** Posts one chat request, as the chat page's client does, with `messages` as the client's history. */
function postChat({
  topicId,
  threadId,
  runId,
  messages,
}: {
  readonly topicId?: unknown;
  readonly threadId: string;
  readonly runId: string;
  readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>;
}): Promise<Response> {
  const url = app.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error('The Odin app has no local URL');
  }
  return fetch(new URL('/api/chat', url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      threadId,
      runId,
      messages: messages.map((message, index) => ({ id: `message-${index}`, ...message })),
      tools: [],
      context: [],
      state: {},
      forwardedProps: { topicId },
    }),
  });
}

/** The conversation a model request carried after its system prompt. */
function conversationOf(
  request: ModelRequest | undefined,
): Array<{ role: string; content: unknown }> {
  return (request?.body.messages ?? [])
    .filter(({ role }) => role !== 'system')
    .map(({ role, content }) => ({ role, content }));
}

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => {
    model.close(resolve);
  });
  await rm(configDirectory, { recursive: true });
  delete process.env['ODIN_CONFIG'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
});

/** The `data:` payloads of a Server-Sent Events body. */
function sseEvents(body: string): Array<typeof SseEvent.Type> {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => decodeSseEvent(line.slice('data: '.length)));
}

test('a chat message starts one Run of the configured Agent and streams the reply', async () => {
  const url = app.resolvedUrls?.local[0];
  expect(url).toBeDefined();

  const response = await fetch(new URL('/api/chat', url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      threadId: 'thread-1',
      runId: 'run-1',
      messages: [{ id: 'message-1', role: 'user', content: 'Hello?' }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  const events = sseEvents(await response.text());

  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(
    events.flatMap((event) => (event.type === 'TEXT_MESSAGE_CONTENT' ? [event.delta] : [])),
  ).toEqual(replyParts);
  expect(events.at(-1)?.type).toBe('RUN_FINISHED');

  expect(modelRequests).toHaveLength(1);
  expect(modelRequests[0]?.authorization).toBe('Bearer test-key');
  expect(modelRequests[0]?.body.messages[0]).toMatchObject({
    role: 'system',
    content: instructions,
  });
  expect(modelRequests[0]?.body.messages.at(-1)).toMatchObject({ role: 'user', content: 'Hello?' });
});

test('a request that is not a chat request is rejected without calling the model', async () => {
  const url = app.resolvedUrls?.local[0];
  const before = modelRequests.length;

  const response = await fetch(new URL('/api/chat', url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{ not json',
  });

  expect(response.status).toBe(400);
  expect(modelRequests).toHaveLength(before);
});

test('the model receives the stored history of the Thread, not the history the client sent', async () => {
  const first = await postChat({
    threadId: 'thread-history',
    runId: 'run-history-1',
    messages: [{ role: 'user', content: 'Hello?' }],
  });
  await first.text();
  const before = modelRequests.length;

  const second = await postChat({
    threadId: 'thread-history',
    runId: 'run-history-2',
    messages: [
      { role: 'user', content: 'A history the client made up.' },
      { role: 'assistant', content: 'A reply Odin never gave.' },
      { role: 'user', content: 'And now?' },
    ],
  });
  await second.text();

  expect(second.status).toBe(200);
  expect(modelRequests).toHaveLength(before + 1);
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    { role: 'user', content: 'Hello?' },
    { role: 'assistant', content: replyParts.join('') },
    { role: 'user', content: 'And now?' },
  ]);
});

test('a Thread reads back from the store after the server restarts', async () => {
  const first = await postChat({
    threadId: 'thread-restart',
    runId: 'run-restart-1',
    messages: [{ role: 'user', content: 'Remember this.' }],
  });
  await first.text();

  await app.close();
  app = await startApp();

  const second = await postChat({
    threadId: 'thread-restart',
    runId: 'run-restart-2',
    messages: [{ role: 'user', content: 'What did I say?' }],
  });
  await second.text();

  expect(second.status).toBe(200);
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    { role: 'user', content: 'Remember this.' },
    { role: 'assistant', content: replyParts.join('') },
    { role: 'user', content: 'What did I say?' },
  ]);
});

test('a repeated Run id is rejected with 409, calls no model, and records nothing', async () => {
  const first = await postChat({
    threadId: 'thread-repeat',
    runId: 'run-repeat',
    messages: [{ role: 'user', content: 'Once.' }],
  });
  await first.text();
  const before = modelRequests.length;

  const repeated = await postChat({
    threadId: 'thread-repeat',
    runId: 'run-repeat',
    messages: [{ role: 'user', content: 'Twice?' }],
  });

  expect(repeated.status).toBe(409);
  expect(await repeated.json()).toMatchObject({ error: expect.stringContaining('run-repeat') });
  expect(modelRequests).toHaveLength(before);

  const next = await postChat({
    threadId: 'thread-repeat',
    runId: 'run-repeat-2',
    messages: [{ role: 'user', content: 'Again.' }],
  });
  await next.text();
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    { role: 'user', content: 'Once.' },
    { role: 'assistant', content: replyParts.join('') },
    { role: 'user', content: 'Again.' },
  ]);
});

test('a request with no user message is rejected with 400 and calls no model', async () => {
  const before = modelRequests.length;

  const response = await postChat({ threadId: 'thread-empty', runId: 'run-empty', messages: [] });

  expect(response.status).toBe(400);
  expect(modelRequests).toHaveLength(before);
});

test('a user message sent as AG-UI text parts reaches the model as its text', async () => {
  const response = await postChat({
    threadId: 'thread-parts',
    runId: 'run-parts',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Hello ' },
          { type: 'text', text: 'in parts.' },
        ],
      },
    ],
  });
  await response.text();

  expect(response.status).toBe(200);
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    { role: 'user', content: 'Hello in parts.' },
  ]);
});

/** The Odin app's URL for `path`. */
function appUrl(path: string): URL {
  const url = app.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error('The Odin app has no local URL');
  }
  return new URL(path, url);
}

const ThreadHydration = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      role: Schema.String,
      parts: Schema.Array(
        Schema.Struct({
          type: Schema.String,
          content: Schema.optional(Schema.String),
          source: Schema.optional(Schema.Struct({ type: Schema.String, value: Schema.String })),
          metadata: Schema.optional(Schema.Struct({ name: Schema.String })),
        }),
      ),
    }),
  ),
  // `runId` names the live output to follow, and `run` the Run itself.
  activeRun: Schema.NullOr(Schema.Struct({ runId: Schema.String, run: Schema.String })),
  interrupts: Schema.Null,
});
const decodeThreadHydration = Schema.decodeUnknownSync(ThreadHydration);

/** Loads a Thread as the chat client does on mount. */
async function loadThread(threadId: string): Promise<typeof ThreadHydration.Type> {
  const response = await fetch(appUrl(`/api/chat?threadId=${encodeURIComponent(threadId)}`), {
    headers: { accept: 'application/json' },
  });
  expect(response.status).toBe(200);
  return decodeThreadHydration(await response.json());
}

/** A loaded Thread's messages as role and text. */
function textsOf(thread: typeof ThreadHydration.Type): Array<{ role: string; text: string }> {
  return thread.messages.map(({ role, parts }) => ({
    role,
    text: parts.map(({ content }) => content ?? '').join(''),
  }));
}

test('loading a Thread returns its stored messages, with string ids, and no Run in progress', async () => {
  const response = await postChat({
    threadId: 'thread-load',
    runId: 'run-load',
    messages: [{ role: 'user', content: 'Load me.' }],
  });
  await response.text();

  const thread = await loadThread('thread-load');

  expect(textsOf(thread)).toEqual([
    { role: 'user', text: 'Load me.' },
    { role: 'assistant', text: replyParts.join('') },
  ]);
  expect(new Set(thread.messages.map(({ id }) => id)).size).toBe(2);
  expect(thread.activeRun).toBeNull();
});

test('loading a Thread that does not exist returns no messages and no Run', async () => {
  const thread = await loadThread('thread-never-seen');

  expect(thread).toEqual({ messages: [], activeRun: null, interrupts: null });
});

test('loading a Thread does not need the model key', async () => {
  const key = process.env['ODIN_TEST_MODEL_KEY'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
  try {
    const thread = await loadThread('thread-no-key');
    expect(thread.messages).toEqual([]);
  } finally {
    process.env['ODIN_TEST_MODEL_KEY'] = key;
  }
});

interface SseFrame {
  /** The event's offset in its Run's live output. */
  readonly id: string | undefined;
  readonly event: typeof SseEvent.Type;
}

/** Reads a Server-Sent Events body one event at a time, so a test can stop part way. */
function sseReader(response: Response) {
  if (response.body === null) {
    throw new Error('The response has no body');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';

  async function next(): Promise<SseFrame | undefined> {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end !== -1) {
        const lines = buffer.slice(0, end).split('\n');
        buffer = buffer.slice(end + 2);
        const field = (name: string) =>
          lines
            .find((line) => line.startsWith(`${name}:`))
            ?.slice(name.length + 1)
            .trim();
        const data = field('data');
        if (data !== undefined && data !== '[DONE]') {
          return { id: field('id'), event: decodeSseEvent(data) };
        }
        continue;
      }
      const { done, value } = await reader.read();
      if (done) {
        return undefined;
      }
      buffer += value;
    }
  }

  return {
    /** Reads events up to and including the first of `type`. */
    async until(type: string): Promise<Array<SseFrame>> {
      const frames: Array<SseFrame> = [];
      for (let frame = await next(); frame !== undefined; frame = await next()) {
        frames.push(frame);
        if (frame.event.type === type) {
          return frames;
        }
      }
      throw new Error(`The stream ended before a ${type} event`);
    },
    /** Reads every remaining event. */
    async rest(): Promise<Array<SseFrame>> {
      const frames: Array<SseFrame> = [];
      for (let frame = await next(); frame !== undefined; frame = await next()) {
        frames.push(frame);
      }
      return frames;
    },
    /** Stops reading, as a client that goes away does. */
    cancel: () => reader.cancel(),
  };
}

/** The text deltas among `frames`, in order. */
function deltasOf(frames: ReadonlyArray<SseFrame>): Array<string> {
  return frames.flatMap(({ event }) =>
    event.type === 'TEXT_MESSAGE_CONTENT' && event.delta !== undefined ? [event.delta] : [],
  );
}

test('a message on a Thread with a Run in progress is rejected with 409, calls no model, and records nothing', async () => {
  const release = holdNextReply();
  const first = sseReader(
    await postChat({
      threadId: 'thread-busy',
      runId: 'run-busy-1',
      messages: [{ role: 'user', content: 'First.' }],
    }),
  );
  await first.until('TEXT_MESSAGE_CONTENT');
  const before = modelRequests.length;

  const second = await postChat({
    threadId: 'thread-busy',
    runId: 'run-busy-2',
    messages: [{ role: 'user', content: 'Second?' }],
  });

  expect(second.status).toBe(409);
  expect(await second.json()).toMatchObject({ error: expect.stringContaining('run-busy-1') });
  expect(modelRequests).toHaveLength(before);
  expect((await loadThread('thread-busy')).activeRun).toEqual({
    runId: 'run-busy-1',
    run: 'run-busy-1',
  });

  release();
  await first.rest();
  const thread = await loadThread('thread-busy');
  expect(textsOf(thread)).toEqual([
    { role: 'user', text: 'First.' },
    { role: 'assistant', text: replyParts.join('') },
  ]);
  expect(thread.activeRun).toBeNull();
});

/** Loads a Thread until its Run in progress has ended, for up to five seconds. */
async function loadSettledThread(threadId: string): Promise<typeof ThreadHydration.Type> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const thread = await loadThread(threadId);
    if (thread.activeRun === null || Date.now() > deadline) {
      return thread;
    }
    await sleep(25);
  }
}

test('a Run continues after its client disconnects, and its reply is recorded', async () => {
  const release = holdNextReply();
  const client = sseReader(
    await postChat({
      threadId: 'thread-detach',
      runId: 'run-detach',
      messages: [{ role: 'user', content: 'Keep going without me.' }],
    }),
  );
  await client.until('TEXT_MESSAGE_CONTENT');

  await client.cancel();
  // Gives the server time to see the disconnect before the model finishes.
  await sleep(100);
  release();

  const thread = await loadSettledThread('thread-detach');
  expect(thread.activeRun).toBeNull();
  expect(textsOf(thread)).toEqual([
    { role: 'user', text: 'Keep going without me.' },
    { role: 'assistant', text: replyParts.join('') },
  ]);
});

test('a client that rejoins a Run in progress from its first chunk receives the whole reply', async () => {
  const release = holdNextReply();
  const original = sseReader(
    await postChat({
      threadId: 'thread-rejoin',
      runId: 'run-rejoin',
      messages: [{ role: 'user', content: 'Follow me.' }],
    }),
  );
  await original.until('TEXT_MESSAGE_CONTENT');
  await original.cancel();

  const rejoined = await fetch(appUrl('/api/chat?offset=-1&runId=run-rejoin'));
  expect(rejoined.status).toBe(200);
  const follower = sseReader(rejoined);
  const before = await follower.until('TEXT_MESSAGE_CONTENT');
  release();
  const frames = [...before, ...(await follower.rest())];

  expect(deltasOf(frames)).toEqual(replyParts);
  expect(frames.at(-1)?.event.type).toBe('RUN_FINISHED');
});

test('a client that reconnects after its last event receives the rest of the Run once', async () => {
  const release = holdNextReply();
  const request = {
    threadId: 'thread-reconnect',
    runId: 'run-reconnect',
    messages: [{ role: 'user', content: 'Do not lose me.' }],
  };
  const original = sseReader(await postChat(request));
  const seen = await original.until('TEXT_MESSAGE_CONTENT');
  await original.cancel();
  const lastEventId = seen.at(-1)?.id;
  expect(lastEventId).toBeDefined();
  const before = modelRequests.length;

  // The chat client re-sends its POST with Last-Event-ID after a dropped
  // connection. The response starts with its first new event, so the model is
  // released before the response is awaited.
  const reconnecting = fetch(appUrl('/api/chat'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'last-event-id': lastEventId ?? '' },
    body: JSON.stringify({
      ...request,
      messages: request.messages.map((message, index) => ({ id: `message-${index}`, ...message })),
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  release();
  const reconnected = await reconnecting;
  expect(reconnected.status).toBe(200);
  const frames = [...seen, ...(await sseReader(reconnected).rest())];

  expect(deltasOf(frames)).toEqual(replyParts);
  expect(frames.at(-1)?.event.type).toBe('RUN_FINISHED');
  expect(modelRequests).toHaveLength(before);
  expect(textsOf(await loadSettledThread('thread-reconnect'))).toEqual([
    { role: 'user', text: 'Do not lose me.' },
    { role: 'assistant', text: replyParts.join('') },
  ]);
});

test('a follower that reconnects with both a first-chunk offset and Last-Event-ID reads on from Last-Event-ID', async () => {
  const release = holdNextReply();
  const original = sseReader(
    await postChat({
      threadId: 'thread-refollow',
      runId: 'run-refollow',
      messages: [{ role: 'user', content: 'Again from where I was.' }],
    }),
  );
  const seen = await original.until('TEXT_MESSAGE_CONTENT');
  await original.cancel();

  const reconnecting = fetch(appUrl('/api/chat?offset=-1&runId=run-refollow'), {
    headers: { 'last-event-id': seen.at(-1)?.id ?? '' },
  });
  release();
  const reconnected = await reconnecting;
  const frames = [...seen, ...(await sseReader(reconnected).rest())];

  expect(deltasOf(frames)).toEqual(replyParts);
});

test('two Threads stream their Runs at the same time, and both replies are recorded', async () => {
  const releaseFirst = holdNextReply();
  const releaseSecond = holdNextReply();
  const first = sseReader(
    await postChat({
      threadId: 'thread-together-1',
      runId: 'run-together-1',
      messages: [{ role: 'user', content: 'One.' }],
    }),
  );
  const firstSeen = await first.until('TEXT_MESSAGE_CONTENT');
  const second = sseReader(
    await postChat({
      threadId: 'thread-together-2',
      runId: 'run-together-2',
      messages: [{ role: 'user', content: 'Two.' }],
    }),
  );
  const secondSeen = await second.until('TEXT_MESSAGE_CONTENT');

  // Both Runs are part way through their replies before either finishes.
  expect((await loadThread('thread-together-1')).activeRun).toEqual({
    runId: 'run-together-1',
    run: 'run-together-1',
  });
  expect((await loadThread('thread-together-2')).activeRun).toEqual({
    runId: 'run-together-2',
    run: 'run-together-2',
  });

  releaseSecond();
  const secondFrames = [...secondSeen, ...(await second.rest())];
  releaseFirst();
  const firstFrames = [...firstSeen, ...(await first.rest())];

  expect(deltasOf(firstFrames)).toEqual(replyParts);
  expect(deltasOf(secondFrames)).toEqual(replyParts);
  expect(textsOf(await loadThread('thread-together-1')).at(-1)).toEqual({
    role: 'assistant',
    text: replyParts.join(''),
  });
  expect(textsOf(await loadThread('thread-together-2')).at(-1)).toEqual({
    role: 'assistant',
    text: replyParts.join(''),
  });
});

/**
 * Stops the app, records a chat turn on `threadId` whose Run `runId` is left
 * `running`, as a server process that was killed mid-Run leaves it, and starts
 * the app again.
 */
async function restartWithRunCutOff(turn: {
  readonly threadId: string;
  readonly runId: string;
  readonly text: string;
  readonly attachments?: ReadonlyArray<AttachmentInput>;
  readonly reply?: string;
}): Promise<void> {
  await app.close();
  await recordRunningTurn(turn);
  app = await startApp();
}

/**
 * Records a chat turn on `threadId` whose Run `runId` is `running`, straight
 * into the store file, so that no server process is running that Run. With
 * `reply`, the Run's Model call finished and its reply is recorded as its
 * first step, as a server stopped before Run completed leaves it.
 */
async function recordRunningTurn({
  threadId,
  runId,
  text,
  attachments,
  reply,
}: {
  readonly threadId: string;
  readonly runId: string;
  readonly text: string;
  readonly attachments?: ReadonlyArray<AttachmentInput>;
  readonly reply?: string;
}): Promise<void> {
  const agent = {
    name: 'Odin',
    instructions,
    model: {
      provider: 'openai-compatible' as const,
      baseURL: `http://127.0.0.1:${modelPort}/v1`,
      model: 'test-model',
      apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
    },
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll([
        { _tag: 'OpenThread', threadId, agentName: agent.name },
        {
          _tag: 'ReceiveInput',
          threadId,
          inputId: `${runId}-input`,
          principal: { kind: 'owner' },
          input: { kind: 'chat', text },
          attachments,
        },
        { _tag: 'StartRun', threadId, runId, inputId: `${runId}-input`, inForce },
      ]);
      if (reply === undefined) {
        return;
      }
      const at = new Date().toISOString();
      const modelCallId = `${runId}-call`;
      yield* store.startModelCall({
        id: modelCallId,
        runId,
        threadId,
        step: 1,
        purpose: 'reply',
        provider: 'Default',
        model: 'test-model',
        startedAt: at,
      });
      const recordReply: Command = {
        _tag: 'RecordAssistantMessage',
        runId,
        step: 1,
        modelCallId,
        messageId: `${runId}-message`,
        text: reply,
      };
      yield* store.endModelCall(
        {
          id: modelCallId,
          endedAt: at,
          outcome: 'finished',
          firstChunkMs: 1,
          usage: null,
          finishReason: 'stop',
          error: null,
          response: [{ messageId: `${runId}-message`, text: reply }],
        },
        [recordReply],
      );
    }).pipe(Effect.provide(storeLayer())),
  );
}

/** What was in force for a Run that a test records straight into the store. */
const inForce = {
  sections: { identity: 'e1', instructions: 'e2', model: 'e3', phrases: 'e4' },
  model: { provider: 'Default', model: 'test-model' },
  serverVersion: '0.0.0',
};

/** The Thread store on the app's database file, opened beside the running app. */
function storeLayer() {
  return threadStoreLayer({ file: join(configDirectory, 'odin.db') });
}

/** Reads the store with `program` through a second connection to the app's file. */
function readStore<A, E>(program: Effect.Effect<A, E, ThreadStore>): Promise<A> {
  return Effect.runPromise(program.pipe(Effect.provide(storeLayer())));
}

test('a Run cut off before its reply is recorded calls the model again under the same Run id, and a client that loads the Thread follows its new live output', async () => {
  // The Thread loads, and the continued Run can be followed, before its model answers.
  const release = holdNextReply('before answering');
  const before = modelRequests.length;
  await restartWithRunCutOff({
    threadId: 'thread-cut',
    runId: 'run-cut',
    text: 'Were you cut off?',
  });

  const thread = await loadThread('thread-cut');
  expect(thread.activeRun?.run).toBe('run-cut');
  const liveOutput = thread.activeRun?.runId ?? '';
  expect(liveOutput).not.toBe('run-cut');
  expect(textsOf(thread)).toEqual([{ role: 'user', text: 'Were you cut off?' }]);
  // The chat page's view names the same live output for the Run.
  const view = await (await fetch(appUrl('/api/threads?threadId=thread-cut'))).json();
  expect(view).toMatchObject({
    transcript: [{ runId: 'run-cut', liveOutput, restartedAt: expect.any(String) }],
  });

  const follower = sseReader(
    await fetch(appUrl(`/api/chat?offset=-1&runId=${encodeURIComponent(liveOutput)}`)),
  );
  // Longer than the live output waits for a first chunk.
  await sleep(300);
  release();
  const frames = await follower.rest();
  expect(deltasOf(frames)).toEqual(replyParts);
  expect(frames.at(-1)?.event.type).toBe('RUN_FINISHED');
  expect(modelRequests).toHaveLength(before + 1);
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    { role: 'user', content: 'Were you cut off?' },
  ]);

  const settled = await loadSettledThread('thread-cut');
  expect(textsOf(settled)).toEqual([
    { role: 'user', text: 'Were you cut off?' },
    { role: 'assistant', text: replyParts.join('') },
  ]);
  const stored = await readStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      return {
        run: Option.getOrUndefined(yield* store.run('run-cut')),
        started: (yield* store.events).filter(
          ({ event }) => event._tag === 'RunStarted' && event.threadId === 'thread-cut',
        ).length,
      };
    }),
  );
  expect(stored).toEqual({
    run: expect.objectContaining({ status: 'completed', liveOutput, lastStep: 1 }),
    started: 1,
  });
  const next = await postChat({
    threadId: 'thread-cut',
    runId: 'run-cut-next',
    messages: [{ role: 'user', content: 'And now?' }],
  });
  await next.text();
  expect(next.status).toBe(200);
});

test('a Run whose reply was recorded before the server stopped completes at the next start without calling the model again', async () => {
  const before = modelRequests.length;
  await restartWithRunCutOff({
    threadId: 'thread-replied',
    runId: 'run-replied',
    text: 'Did you answer?',
    reply: 'I did.',
  });

  const thread = await loadThread('thread-replied');

  expect(thread.activeRun).toBeNull();
  expect(textsOf(thread)).toEqual([
    { role: 'user', text: 'Did you answer?' },
    { role: 'assistant', text: 'I did.' },
  ]);
  expect(modelRequests).toHaveLength(before);
  const run = await readStore(Effect.flatMap(ThreadStore, (store) => store.run('run-replied')));
  expect(Option.getOrUndefined(run)?.status).toBe('completed');
});

test('a Run cut off by a restart is failed when its retry cannot start, and its Thread takes new messages', async () => {
  const key = process.env['ODIN_TEST_MODEL_KEY'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
  const requestsBefore = modelRequests.length;
  try {
    await restartWithRunCutOff({
      threadId: 'thread-no-retry',
      runId: 'run-no-retry',
      text: 'Hello?',
    });
    const thread = await loadThread('thread-no-retry');
    expect(thread.activeRun).toBeNull();
    expect(textsOf(thread)).toEqual([{ role: 'user', text: 'Hello?' }]);
    expect(modelRequests).toHaveLength(requestsBefore);
  } finally {
    process.env['ODIN_TEST_MODEL_KEY'] = key;
  }

  const next = await postChat({
    threadId: 'thread-no-retry',
    runId: 'run-no-retry-next',
    messages: [{ role: 'user', content: 'Are you there now?' }],
  });
  await next.text();
  expect(next.status).toBe(200);
});

/** Asks the server to stop a Run, as the chat client's Stop does; a string body is sent as is. */
function postStop(body: unknown): Promise<Response> {
  return fetch(appUrl('/api/chat/cancel'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** Polls `condition` every 25 ms for up to five seconds, and answers its last result. */
async function eventually(condition: () => boolean): Promise<boolean> {
  const deadline = Date.now() + 5000;
  while (!condition() && Date.now() < deadline) {
    await sleep(25);
  }
  return condition();
}

test('stopping a Run mid-reply aborts its model request and keeps the reply so far', async () => {
  holdNextReply();
  const client = sseReader(
    await postChat({
      threadId: 'thread-stop',
      runId: 'run-stop',
      messages: [{ role: 'user', content: 'Tell me a long story.' }],
    }),
  );
  await client.until('TEXT_MESSAGE_CONTENT');
  const modelRequest = modelRequests.at(-1);

  const stop = await postStop({ runId: 'run-stop', threadId: 'thread-stop' });

  expect(stop.status).toBe(204);
  expect(await eventually(() => modelRequest?.aborted === true)).toBe(true);
  expect((await client.rest()).at(-1)?.event).toMatchObject({
    type: 'RUN_ERROR',
    message: 'The owner stopped the Run.',
  });
  const thread = await loadThread('thread-stop');
  expect(thread.activeRun).toBeNull();
  expect(textsOf(thread)).toEqual([
    { role: 'user', text: 'Tell me a long story.' },
    { role: 'assistant', text: replyParts[0] },
  ]);

  const next = await postChat({
    threadId: 'thread-stop',
    runId: 'run-stop-2',
    messages: [{ role: 'user', content: 'Go on.' }],
  });
  await next.text();
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    { role: 'user', content: 'Tell me a long story.' },
    { role: 'assistant', content: replyParts[0] },
    { role: 'user', content: 'Go on.' },
  ]);
});

test('stopping a Run before the model answers aborts its model request and records no reply', async () => {
  holdNextReply('before answering');
  const before = modelRequests.length;
  const client = sseReader(
    await postChat({
      threadId: 'thread-stop-early',
      runId: 'run-stop-early',
      messages: [{ role: 'user', content: 'Are you there?' }],
    }),
  );
  expect(await eventually(() => modelRequests.length > before)).toBe(true);
  const modelRequest = modelRequests.at(-1);

  const stop = await postStop({ runId: 'run-stop-early', threadId: 'thread-stop-early' });

  expect(stop.status).toBe(204);
  expect(await eventually(() => modelRequest?.aborted === true)).toBe(true);
  expect((await client.rest()).at(-1)?.event).toMatchObject({ type: 'RUN_ERROR' });
  const thread = await loadThread('thread-stop-early');
  expect(thread.activeRun).toBeNull();
  expect(textsOf(thread)).toEqual([{ role: 'user', text: 'Are you there?' }]);
});

test('stopping a Run that has ended is answered with 409, and a Run the Thread does not have with 404', async () => {
  const done = await postChat({
    threadId: 'thread-stop-ended',
    runId: 'run-stop-ended',
    messages: [{ role: 'user', content: 'Hi.' }],
  });
  await done.text();

  const ended = await postStop({ runId: 'run-stop-ended', threadId: 'thread-stop-ended' });
  expect(ended.status).toBe(409);
  expect(await ended.json()).toMatchObject({ error: expect.stringContaining('completed') });

  const unknown = await postStop({ runId: 'run-never-started', threadId: 'thread-stop-ended' });
  expect(unknown.status).toBe(404);
  const elsewhere = await postStop({ runId: 'run-stop-ended', threadId: 'thread-stop-other' });
  expect(elsewhere.status).toBe(404);

  expect(textsOf(await loadThread('thread-stop-ended')).at(-1)).toEqual({
    role: 'assistant',
    text: replyParts.join(''),
  });
});

test.each([
  ['a body that is not JSON', 'stop it'],
  ['no runId', { threadId: 'thread-stop-bad' }],
  ['a threadId that is not text', { runId: 'run-stop-bad', threadId: 7 }],
  ['an empty runId', { runId: '', threadId: 'thread-stop-bad' }],
  ['a runId with a line feed', { runId: 'run\nstop', threadId: 'thread-stop-bad' }],
])('a stop request with %s is rejected with 400', async (_case, body) => {
  const response = await postStop(body);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: expect.any(String) });
});

test('stopping a Run that no server process is running frees its Thread', async () => {
  // Opens the store first, so that recovery at boot does not settle the Run
  // this test records as one a stopped process left behind.
  await loadThread('thread-orphan-warm');
  await recordRunningTurn({ threadId: 'thread-orphan', runId: 'run-orphan', text: 'Anyone?' });
  expect((await loadThread('thread-orphan')).activeRun).toEqual({
    runId: 'run-orphan',
    run: 'run-orphan',
  });

  const stop = await postStop({ runId: 'run-orphan', threadId: 'thread-orphan' });

  expect(stop.status).toBe(204);
  const thread = await loadThread('thread-orphan');
  expect(thread.activeRun).toBeNull();
  expect(textsOf(thread)).toEqual([{ role: 'user', text: 'Anyone?' }]);
});

/**
 * Makes the store file refuse to append events of the `types`, while `during`
 * runs, as a disk that fails part way through a stop does.
 */
async function refusingEvents<T>(
  types: ReadonlyArray<'RunStopped' | 'RunFailed'>,
  during: () => Promise<T>,
): Promise<T> {
  const db = new DatabaseSync(join(configDirectory, 'odin.db'));
  try {
    for (const type of types) {
      db.exec(
        `CREATE TRIGGER reject_${type} BEFORE INSERT ON events WHEN NEW.type = '${type}' BEGIN SELECT RAISE(ABORT, 'reject ${type} append'); END;`,
      );
    }
    return await during();
  } finally {
    for (const type of types) {
      db.exec(`DROP TRIGGER IF EXISTS reject_${type}`);
    }
    db.close();
  }
}

test('a stop the store refuses fails a Run that no server process is running, and frees its Thread', async () => {
  await loadThread('thread-refused-warm');
  await recordRunningTurn({ threadId: 'thread-refused', runId: 'run-refused', text: 'Anyone?' });

  const stop = await refusingEvents(['RunStopped'], () =>
    postStop({ runId: 'run-refused', threadId: 'thread-refused' }),
  );

  expect(stop.status).toBe(500);
  const { error } = Schema.decodeUnknownSync(Schema.Struct({ error: Schema.String }))(
    await stop.json(),
  );
  const recorded = await readStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      return {
        status: Option.getOrUndefined(yield* store.run('run-refused'))?.status,
        reason: yield* store.failureReason('run-refused'),
      };
    }),
  );
  expect(recorded).toEqual({ status: 'failed', reason: error });
  expect((await loadThread('thread-refused')).activeRun).toBeNull();
  const next = await postChat({
    threadId: 'thread-refused',
    runId: 'run-refused-next',
    messages: [{ role: 'user', content: 'Are you there now?' }],
  });
  await next.text();
  expect(next.status).toBe(200);
});

test('a stop the store refuses, with its failure refused too, leaves the Run running', async () => {
  await loadThread('thread-unrecorded-warm');
  await recordRunningTurn({
    threadId: 'thread-unrecorded',
    runId: 'run-unrecorded',
    text: 'Anyone?',
  });

  const stop = await refusingEvents(['RunStopped', 'RunFailed'], () =>
    postStop({ runId: 'run-unrecorded', threadId: 'thread-unrecorded' }),
  );

  expect(stop.status).toBe(500);
  expect(await stop.json()).toMatchObject({
    error: expect.stringContaining('Failed to execute statement'),
  });
  expect((await loadThread('thread-unrecorded')).activeRun?.run).toBe('run-unrecorded');
  const again = await postStop({ runId: 'run-unrecorded', threadId: 'thread-unrecorded' });
  expect(again.status).toBe(204);
});

test.each(['', 'run\r\nsplit'])(
  'a chat message whose runId is %j is rejected with 400, calls no model, and records nothing',
  async (runId) => {
    const before = modelRequests.length;
    const threadId = `thread-bad-run-${runId.length}`;

    const response = await postChat({
      threadId,
      runId,
      messages: [{ role: 'user', content: 'Hello?' }],
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('runId') });
    expect(modelRequests).toHaveLength(before);
    expect(await loadThread(threadId)).toEqual({ messages: [], activeRun: null, interrupts: null });
  },
);

test('the list follows concurrent replies and restores the selected transcript alone', async () => {
  const first = holdNextReply();
  const a = sseReader(
    await postChat({
      threadId: 'view-a',
      runId: 'view-a1',
      messages: [{ role: 'user', content: 'First' }],
    }),
  );
  await a.until('TEXT_MESSAGE_CONTENT');
  const second = holdNextReply('before answering');
  const b = sseReader(
    await postChat({
      threadId: 'view-b',
      runId: 'view-b1',
      messages: [{ role: 'user', content: 'Second' }],
    }),
  );
  const url = appUrl('/api/threads?threadId=view-a');
  expect(await (await fetch(url)).json()).toMatchObject({
    threads: expect.arrayContaining([
      expect.objectContaining({
        threadId: 'view-a',
        latest: expect.objectContaining({ status: 'replying' }),
      }),
      expect.objectContaining({
        threadId: 'view-b',
        latest: expect.objectContaining({ status: 'thinking' }),
      }),
    ]),
    transcript: [{ text: 'First', status: 'replying', replies: [] }],
  });
  first();
  await a.rest();
  expect(await (await fetch(url)).json()).toMatchObject({
    transcript: [{ text: 'First', status: 'completed', replies: [replyParts.join('')] }],
  });
  second();
  await b.rest();
});

test('unchanged chat reads skip the transcript until the view changes', async () => {
  const release = holdNextReply('before answering');
  const reader = sseReader(
    await postChat({
      threadId: 'view-cache',
      runId: 'view-cache-1',
      messages: [{ role: 'user', content: 'Wait' }],
    }),
  );
  const url = appUrl('/api/threads?threadId=view-cache');
  const thinking = await fetch(url);
  const etag = thinking.headers.get('etag');
  expect(etag).toBeTruthy();
  const headers = { 'If-None-Match': etag ?? '' };
  expect((await fetch(url, { headers })).status).toBe(304);
  expect((await fetch(appUrl('/api/threads'), { headers })).status).toBe(200);
  release();
  await reader.rest();
  const done = await fetch(url, { headers });
  expect(done.status).toBe(200);
  expect(await done.json()).toMatchObject({ transcript: [{ status: 'completed' }] });
});

test('saving instructions during a reply changes only the next Run', async () => {
  const url = appUrl('/api/agent/settings');
  const readRevision = Schema.decodeUnknownSync(
    Schema.Struct({
      revisions: Schema.Struct({ instructions: Schema.String }),
    }),
  );
  async function setInstructions(value: string) {
    const current = readRevision(await (await fetch(url)).json());
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        section: 'instructions',
        revision: current.revisions.instructions,
        value,
      }),
    });
    expect(response.status).toBe(200);
  }
  const release = holdNextReply();
  const start = modelRequests.length;
  const live = sseReader(
    await postChat({
      threadId: 'old-settings',
      runId: 'before-save',
      messages: [{ role: 'user', content: 'First.' }],
    }),
  );
  const first = await live.until('TEXT_MESSAGE_CONTENT');
  try {
    await setInstructions('Give examples.');
    const next = await postChat({
      threadId: 'new-settings',
      runId: 'after-save',
      messages: [{ role: 'user', content: 'Second.' }],
    });
    expect(await next.text()).toContain('RUN_FINISHED');
    expect(modelRequests.slice(start).map((request) => request.body.messages[0]?.content)).toEqual([
      instructions,
      'Give examples.',
    ]);
    expect((await loadThread('old-settings')).activeRun?.runId).toBe('before-save');
    release();
    expect(deltasOf([...first, ...(await live.rest())])).toEqual(replyParts);
  } finally {
    release();
    await setInstructions(instructions);
  }
});

test('filing uses the hosted Agent and a refused first Topic sends no model request', async () => {
  const threadId = 'filing';
  const url = appUrl('/api/threads?threadId=' + threadId);
  const change = (body: unknown) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect((await change({ action: 'pin', pinned: 'yes' })).status).toBe(400);
  const created = await change({ action: 'create', name: 'Fleet', agentId: 'Other' });
  expect(created.status).toBe(200);
  const { topicId } = Schema.decodeUnknownSync(Schema.Struct({ topicId: Schema.String }))(
    await created.json(),
  );
  const send = (topic: unknown) =>
    postChat({
      threadId,
      runId: 'filing-run',
      messages: [{ role: 'user', content: 'Backups' }],
      topicId: topic,
    });
  const before = modelRequests.length;
  expect((await send(123)).status).toBe(400);
  expect((await send('gone')).status).toBe(409);
  expect(modelRequests).toHaveLength(before);
  const response = await send(topicId);
  expect(response.status).toBe(200);
  await response.text();
  const first = await fetch(url);
  expect(await first.json()).toMatchObject({
    topics: [{ id: topicId, name: 'Fleet' }],
    threads: expect.arrayContaining([
      expect.objectContaining({ threadId: 'filing', topicId, pinned: false }),
    ]),
  });
  expect((await change({ action: 'pin', threadId: 'filing', pinned: true })).status).toBe(200);
  const next = await fetch(url, { headers: { 'If-None-Match': first.headers.get('etag')! } });
  expect(next.status).toBe(200);
  const view = Schema.decodeUnknownSync(
    Schema.Struct({ topics: Schema.Array(Schema.Struct({ revision: Schema.String })) }),
  )(await next.json());
  const revision = view.topics[0].revision;
  expect((await change({ action: 'rename', topicId, name: 'Ops', revision })).status).toBe(200);
  expect((await change({ action: 'remove', topicId, revision })).status).toBe(409);
  expect(
    (await change({ action: 'move', threadId: 'filing', from: topicId, topicId: null })).status,
  ).toBe(200);
  expect(await (await fetch(url)).json()).toMatchObject({
    threads: expect.arrayContaining([
      expect.objectContaining({ threadId: 'filing', topicId: null, pinned: true }),
    ]),
  });
}, 30_000);

/** Posts one owner's filing edit to the Thread list's endpoint. */
function fileEdit(body: unknown) {
  return fetch(appUrl('/api/threads'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Starts a Thread with one finished chat Run, as the owner's first message does. */
async function startThread(threadId: string, text: string) {
  const response = await postChat({
    threadId,
    runId: threadId + '-run',
    messages: [{ role: 'user', content: text }],
  });
  expect(response.status).toBe(200);
  await response.text();
}

const titleOf = async (threadId: string) =>
  Schema.decodeUnknownSync(
    Schema.Struct({
      threads: Schema.Array(Schema.Struct({ threadId: Schema.String, title: Schema.String })),
    }),
  )(await (await fetch(appUrl('/api/threads?threadId=' + threadId))).json()).threads.find(
    (row) => row.threadId === threadId,
  )?.title;

test('renameThread records the owner’s rename, and the Thread shows the title after a reload', async () => {
  const threadId = 'owner-rename';
  await startThread(threadId, 'Restart valhalla Saturday');

  const response = await fileEdit({ action: 'renameThread', threadId, title: '  Fleet plan  ' });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({});
  expect(await titleOf(threadId)).toBe('Fleet plan');
  const log = await readStore(Effect.flatMap(ThreadStore, (store) => store.events));
  expect(
    log.flatMap(({ event }) =>
      event._tag === 'ThreadRenamed' && event.threadId === threadId ? [event] : [],
    ),
  ).toEqual([
    {
      _tag: 'ThreadRenamed',
      threadId,
      principal: { kind: 'owner' },
      title: 'Fleet plan',
      source: 'owner',
    },
  ]);
}, 30_000);

test('renameThread refuses a blank or over-long title with 409 and its sentence, and keeps the title', async () => {
  const threadId = 'owner-rename-refused';
  await startThread(threadId, 'Disk alerts on midgard');

  for (const title of ['   ', 'x'.repeat(81), 'Two\nlines']) {
    const response = await fileEdit({ action: 'renameThread', threadId, title });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Choose a single-line title of 1 to 80 characters.',
    });
  }
  expect(await titleOf(threadId)).toBe('Disk alerts on midgard');
}, 30_000);

test('renameThread refuses another Agent’s Thread and a request with no title', async () => {
  await readStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({
        _tag: 'ConfigureAgent',
        agent: {
          name: 'Other',
          instructions,
          model: {
            provider: 'openai-compatible',
            baseURL: 'http://127.0.0.1:1/v1',
            model: 'test-model',
            apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
          },
        },
      });
      yield* store.execute({ _tag: 'OpenThread', threadId: 'foreign', agentName: 'Other' });
    }),
  );

  const foreign = await fileEdit({ action: 'renameThread', threadId: 'foreign', title: 'Mine' });
  expect(foreign.status).toBe(409);
  expect(await foreign.json()).toEqual({ error: 'This Thread is unavailable.' });
  expect((await fileEdit({ action: 'renameThread', threadId: 'foreign' })).status).toBe(400);
});

test('settling a Thread keeps its place, waits for a running reply, and a chat message returns it', async () => {
  const threadId = 'settling';
  const url = appUrl('/api/threads?threadId=' + threadId);
  const change = (body: unknown) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const row = async () => {
    const view = Schema.decodeUnknownSync(
      Schema.Struct({
        threads: Schema.Array(
          Schema.Struct({
            threadId: Schema.String,
            settledAt: Schema.NullOr(Schema.String),
            activityAt: Schema.String,
          }),
        ),
      }),
    )(await (await fetch(url)).json());
    return view.threads;
  };
  expect((await change({ action: 'settle' })).status).toBe(400);
  expect((await change({ action: 'return', threadId: '' })).status).toBe(400);
  const release = holdNextReply();
  const live = sseReader(
    await postChat({
      threadId,
      runId: 'settling-run',
      messages: [{ role: 'user', content: 'Hi' }],
    }),
  );
  await live.until('TEXT_MESSAGE_CONTENT');
  const busy = await change({ action: 'settle', threadId });
  expect(busy.status).toBe(409);
  expect(await busy.json()).toEqual({
    error: 'This Thread has a reply in progress. Settle it when the reply finishes.',
  });
  release();
  await live.rest();
  const before = await row();
  expect((await change({ action: 'settle', threadId })).status).toBe(200);
  expect((await change({ action: 'settle', threadId })).status).toBe(200);
  const after = await row();
  expect(after.map((r) => r.threadId)).toEqual(before.map((r) => r.threadId));
  const settled = after.find((r) => r.threadId === threadId);
  const unsettled = before.find((r) => r.threadId === threadId);
  expect(settled?.settledAt).toEqual(expect.any(String));
  expect(settled?.activityAt).toBe(unsettled?.activityAt);
  expect((await change({ action: 'return', threadId })).status).toBe(200);
  expect((await change({ action: 'return', threadId })).status).toBe(200);
  expect((await row()).find((r) => r.threadId === threadId)?.settledAt).toBeNull();
  await change({ action: 'settle', threadId });
  const again = await postChat({
    threadId,
    runId: 'settling-run-2',
    messages: [{ role: 'user', content: 'Hi again' }],
  });
  expect(again.status).toBe(200);
  await again.text();
  expect((await row()).find((r) => r.threadId === threadId)?.settledAt).toBeNull();
}, 30_000);

// Chat Attachments (docs/thread-store.md, "A chat message" and "Reading an attachment").

const pngBytes = Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
  Buffer.from('a tiny picture'),
]);
const logText = 'GET /v1/models 200\nGET /v1/chat 502\n';
const contentId = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** A new attachment part, as the chat page sends one. */
function newPart(kind: 'image' | 'document', name: string, bytes: Buffer, mimeType?: string) {
  return {
    type: kind,
    source: {
      type: 'data',
      value: bytes.toString('base64'),
      mimeType: mimeType ?? (kind === 'image' ? 'image/png' : 'text/plain'),
    },
    metadata: { name },
  };
}

/** A stored attachment part, as Send again sends one. */
function storedPart(kind: 'image' | 'document', name: string, id: string) {
  return {
    type: kind,
    source: { type: 'url', value: `/api/attachments/${id}` },
    metadata: { name },
  };
}

const imageUrlPart = {
  type: 'image_url',
  image_url: { url: `data:image/png;base64,${pngBytes.toString('base64')}`, detail: 'auto' },
};
const logBlock = {
  type: 'text',
  text: `<attachment name="cliproxy.log">\n${logText}\n</attachment>`,
};

test('a message with attachments sends the model its text, its text files, then its images', async () => {
  const response = await postChat({
    threadId: 'attach-send',
    runId: 'attach-send-1',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', content: 'What failed?' },
          newPart('image', 'shot.png', pngBytes),
          newPart('document', 'cliproxy.log', Buffer.from(logText)),
        ],
      },
    ],
  });
  await response.text();

  expect(response.status).toBe(200);
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    {
      role: 'user',
      content: [{ type: 'text', text: 'What failed?' }, logBlock, imageUrlPart],
    },
  ]);
});

test('the bytes decide an attachment kind, never the part type or claimed type', async () => {
  const response = await postChat({
    threadId: 'attach-kind',
    runId: 'attach-kind-1',
    messages: [
      {
        role: 'user',
        content: [newPart('image', 'cliproxy.log', Buffer.from(logText), 'image/png')],
      },
    ],
  });
  await response.text();

  expect(response.status).toBe(200);
  // The model adapter sends a lone text part as plain content.
  expect(conversationOf(modelRequests.at(-1))).toEqual([{ role: 'user', content: logBlock.text }]);
  const read = await fetch(appUrl(`/api/attachments/${contentId(Buffer.from(logText))}`));
  expect(read.headers.get('content-type')).toBe('text/plain; charset=utf-8');
});

test.each([
  [
    'a file that is neither an image nor text',
    [newPart('document', 'report.pdf', Buffer.from('255044462d312e37e2e3cfd300', 'hex'))],
    "report.pdf can't be attached. Odin takes images and text files.",
  ],
  [
    'an image over 5 MB',
    [newPart('image', 'clip.png', Buffer.concat([pngBytes, Buffer.alloc(6 * 1024 * 1024)]))],
    'clip.png is 6.0 MB. Images can be up to 5 MB.',
  ],
  [
    'five attachments',
    Array.from({ length: 5 }, (_, i) => newPart('document', `${i}.txt`, Buffer.from('hi'))),
    'A message can carry 4 attachments.',
  ],
  [
    'a name with a control character',
    [newPart('document', 'bad\nname.txt', Buffer.from('hi'))],
    "A file's name can't be used. Rename it and attach it again.",
  ],
])('%s is refused with 400 and calls no model', async (_case, parts, sentence) => {
  const before = modelRequests.length;
  const response = await postChat({
    threadId: 'attach-refused',
    runId: 'attach-refused-1',
    messages: [{ role: 'user', content: [{ type: 'text', content: 'See.' }, ...parts] }],
  });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: sentence });
  expect(modelRequests).toHaveLength(before);
  expect((await loadThread('attach-refused')).messages).toEqual([]);
});

test.each([
  [
    'an attachment part of another type',
    { type: 'audio', source: { type: 'data', value: 'AA==' } },
  ],
  ['an attachment part with no name', { type: 'image', source: { type: 'data', value: 'AA==' } }],
  [
    'a part that is not base64',
    {
      type: 'image',
      source: { type: 'data', value: '%%%', mimeType: 'image/png' },
      metadata: { name: 'a.png' },
    },
  ],
  ['a stored part with a malformed id', storedPart('image', 'a.png', 'ABC')],
  [
    'a stored part at another route',
    {
      type: 'image',
      source: { type: 'url', value: 'https://example.com/a.png' },
      metadata: { name: 'a.png' },
    },
  ],
])('%s is refused with 400 and calls no model', async (_case, part) => {
  const before = modelRequests.length;
  const response = await postChat({
    threadId: 'attach-shape',
    runId: 'attach-shape-1',
    messages: [{ role: 'user', content: [{ type: 'text', content: 'See.' }, part] }],
  });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: expect.any(String) });
  expect(modelRequests).toHaveLength(before);
});

test('a message with neither text nor an attachment is refused with 400', async () => {
  const response = await postChat({
    threadId: 'attach-empty',
    runId: 'attach-empty-1',
    messages: [{ role: 'user', content: [] }],
  });

  expect(response.status).toBe(400);
});

test('a message of attachments alone is accepted', async () => {
  const response = await postChat({
    threadId: 'attach-alone',
    runId: 'attach-alone-1',
    messages: [{ role: 'user', content: [newPart('image', 'shot.png', pngBytes)] }],
  });
  await response.text();

  expect(response.status).toBe(200);
  expect(conversationOf(modelRequests.at(-1))).toEqual([{ role: 'user', content: [imageUrlPart] }]);
});

test('Send again reuses held content by its id, and an id the store does not hold is refused', async () => {
  const first = await postChat({
    threadId: 'attach-again',
    runId: 'attach-again-1',
    messages: [{ role: 'user', content: [newPart('image', 'shot.png', pngBytes)] }],
  });
  await first.text();
  const before = modelRequests.length;

  const missing = await postChat({
    threadId: 'attach-again',
    runId: 'attach-again-2',
    messages: [{ role: 'user', content: [storedPart('image', 'gone.png', 'ef'.repeat(32))] }],
  });
  expect(missing.status).toBe(409);
  expect(modelRequests).toHaveLength(before);

  const again = await postChat({
    threadId: 'attach-again',
    runId: 'attach-again-3',
    messages: [{ role: 'user', content: [storedPart('image', 'shot.png', contentId(pngBytes))] }],
  });
  await again.text();
  expect(again.status).toBe(200);
  expect(conversationOf(modelRequests.at(-1))).toEqual([
    {
      role: 'user',
      content: `<attachment name="shot.png" id="${contentId(pngBytes)}" />`,
    },
    { role: 'assistant', content: replyParts.join('') },
    { role: 'user', content: [imageUrlPart] },
  ]);
});

test('loading a Thread gives a message one stored part per attachment', async () => {
  const response = await postChat({
    threadId: 'attach-load',
    runId: 'attach-load-1',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', content: 'Both.' },
          newPart('document', 'cliproxy.log', Buffer.from(logText)),
          newPart('image', 'shot.png', pngBytes),
        ],
      },
    ],
  });
  await response.text();

  const thread = await loadThread('attach-load');
  expect(thread.messages[0]?.parts).toEqual([
    { type: 'text', content: 'Both.' },
    storedPart('document', 'cliproxy.log', contentId(Buffer.from(logText))),
    storedPart('image', 'shot.png', contentId(pngBytes)),
  ]);
});

test('a retry at boot sends the model the Input attachments again', async () => {
  const release = holdNextReply('before answering');
  await restartWithRunCutOff({
    threadId: 'attach-retry',
    runId: 'attach-retry-1',
    text: 'Still there?',
    attachments: [
      {
        kind: 'new',
        ref: {
          id: contentId(pngBytes),
          name: 'shot.png',
          contentType: 'image/png',
          size: pngBytes.length,
        },
        bytes: new Uint8Array(pngBytes),
      },
      {
        kind: 'new',
        ref: {
          id: contentId(Buffer.from(logText)),
          name: 'cliproxy.log',
          contentType: 'text/plain; charset=utf-8',
          size: Buffer.byteLength(logText),
        },
        bytes: new Uint8Array(Buffer.from(logText)),
      },
    ],
  });
  await loadThread('attach-retry');
  release();
  await loadSettledThread('attach-retry');

  expect(conversationOf(modelRequests.at(-1))).toEqual([
    { role: 'user', content: [{ type: 'text', text: 'Still there?' }, logBlock, imageUrlPart] },
  ]);
});

test('an attachment is read by its content id with its stored type, never sniffed, cached for good', async () => {
  const response = await postChat({
    threadId: 'attach-read',
    runId: 'attach-read-1',
    messages: [
      {
        role: 'user',
        content: [
          newPart('image', 'shot.png', pngBytes),
          newPart('document', 'cliproxy.log', Buffer.from(logText)),
        ],
      },
    ],
  });
  await response.text();

  const image = await fetch(appUrl(`/api/attachments/${contentId(pngBytes)}`));
  expect(image.status).toBe(200);
  expect(image.headers.get('content-type')).toBe('image/png');
  expect(image.headers.get('x-content-type-options')).toBe('nosniff');
  expect(image.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  expect(Buffer.from(await image.arrayBuffer())).toEqual(pngBytes);

  const log = await fetch(appUrl(`/api/attachments/${contentId(Buffer.from(logText))}`));
  expect(log.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(log.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await log.text()).toBe(logText);

  expect((await fetch(appUrl(`/api/attachments/${'0'.repeat(64)}`))).status).toBe(404);
  expect((await fetch(appUrl('/api/attachments/not-an-id'))).status).toBe(400);
  expect((await fetch(appUrl(`/api/attachments/${'A'.repeat(64)}`))).status).toBe(400);
});

// Model call and Context records (docs/thread-store.md, "Model calls and Contexts").

test('every model call has a Model call row whose Context reproduces byte for byte the request the model received', async () => {
  const first = modelRequests.length;
  const opening = await postChat({
    threadId: 'thread-context',
    runId: 'run-context-1',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', content: 'What failed?' },
          newPart('image', 'shot.png', pngBytes),
          newPart('document', 'cliproxy.log', Buffer.from(logText)),
        ],
      },
    ],
  });
  await opening.text();
  const followUp = await postChat({
    threadId: 'thread-context',
    runId: 'run-context-2',
    messages: [{ role: 'user', content: 'And why?' }],
  });
  await followUp.text();
  const received = modelRequests.slice(first).map(({ raw }) => raw);

  const recorded = await readStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const calls = [
        ...(yield* store.modelCalls('run-context-1')),
        ...(yield* store.modelCalls('run-context-2')),
      ];
      const requests = yield* Effect.forEach(calls, (call) => store.contextRequest(call.id));
      return { calls, requests: requests.map(Option.getOrUndefined) };
    }),
  );

  expect(received).toHaveLength(2);
  expect(recorded.requests).toEqual(received);
  expect(recorded.calls).toMatchObject([
    {
      runId: 'run-context-1',
      step: 1,
      purpose: 'reply',
      provider: 'Default',
      model: 'test-model',
      parameters: expect.objectContaining({ stream: true }),
      outcome: 'finished',
      finishReason: 'stop',
      usage: expect.anything(),
      response: [{ text: replyParts.join('') }],
      events: [expect.any(String)],
    },
    { runId: 'run-context-2', step: 1, outcome: 'finished' },
  ]);
  // Neither the key's value nor the request's headers are recorded anywhere in the store.
  const files = await Promise.all(
    ['odin.db', 'odin.db-wal'].map((name) =>
      readFile(join(configDirectory, name)).catch(() => Buffer.alloc(0)),
    ),
  );
  for (const bytes of files) {
    expect(bytes.includes('test-key')).toBe(false);
    expect(bytes.includes('Bearer')).toBe(false);
  }
});

const runProcess = promisify(execFile);

test('a second process reads the store file while a Run is streaming', async () => {
  const release = holdNextReply();
  const client = sseReader(
    await postChat({
      threadId: 'thread-reader',
      runId: 'run-reader',
      messages: [{ role: 'user', content: 'Read me while I stream.' }],
    }),
  );
  await client.until('TEXT_MESSAGE_CONTENT');

  // A read-only connection with no busy wait: a lock would fail it at once.
  const reader = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const read = (query) => db.prepare(query).get('run-reader');
    process.stdout.write(JSON.stringify({
      mode: db.prepare('PRAGMA journal_mode').get().journal_mode,
      run: read('SELECT status FROM runs WHERE id = ?'),
      call: read('SELECT step, ended_at AS endedAt FROM model_calls WHERE run_id = ?'),
    }));
  `;
  const { stdout } = await runProcess(
    process.execPath,
    ['-e', reader, join(configDirectory, 'odin.db')],
    { timeout: 10_000 },
  );
  release();
  await client.rest();

  expect(JSON.parse(stdout)).toEqual({
    mode: 'wal',
    run: { status: 'running' },
    call: { step: 1, endedAt: null },
  });
});

test('a Run in one Thread finds what was said in another with the search tool, and the call is among the exchange’s tool calls', async () => {
  const earlier = await postChat({
    threadId: 'thread-ferry-a',
    runId: 'run-ferry-a',
    messages: [{ role: 'user', content: 'The ferry to Vashon leaves from pier four.' }],
  });
  await earlier.text();
  scriptedToolCalls.push(
    { id: 'call-ferry', name: 'search_history', arguments: '{"query":"ferry pier"}' },
    undefined,
  );
  const before = modelRequests.length;

  const later = await postChat({
    threadId: 'thread-ferry-b',
    runId: 'run-ferry-b',
    messages: [{ role: 'user', content: 'Where did I say the ferry leaves from?' }],
  });
  const events = sseEvents(await later.text());

  // The model was offered the tool, ran it, and answered with its result in hand.
  expect(modelRequests).toHaveLength(before + 2);
  expect(modelRequests[before]?.raw).toContain('"search_history"');
  const result = conversationOf(modelRequests.at(-1)).find(({ role }) => role === 'tool');
  expect(result?.content).toContain('thread-ferry-a');
  expect(result?.content).toContain('The ferry to Vashon leaves from pier four.');
  expect(
    events.flatMap((event) => (event.type === 'TEXT_MESSAGE_CONTENT' ? [event.delta] : [])),
  ).toEqual(replyParts);
  const view = await readStore(
    Effect.flatMap(ThreadStore, (store) => store.chatView('Odin', 'thread-ferry-b')),
  );
  // The call carries the id Odin gave it, never the model's.
  const odinId = view.transcript.at(-1)?.toolCalls[0]?.id;
  expect(odinId).toMatch(/^call_[0-9a-f]{24}$/);
  expect(view.transcript.at(-1)?.toolCalls).toMatchObject([
    { id: odinId, name: 'search_history', outcome: 'returned' },
  ]);
  expect(modelRequests.at(-1)?.raw).toContain(`"tool_call_id":"${odinId}"`);
  expect(modelRequests.at(-1)?.raw).not.toContain('call-ferry');
  // The Policy decided the call before it started, under the default rows: a read runs.
  const log = await readStore(Effect.flatMap(ThreadStore, (store) => store.events));
  const decisions = log.flatMap(({ event }) =>
    event._tag === 'ToolCallDecided' && event.runId === 'run-ferry-b' ? [event] : [],
  );
  expect(decisions).toMatchObject([
    {
      toolCallId: odinId,
      toolClass: 'read',
      outcome: 'allow',
      rule: { source: 'default', row: 'owner-read' },
      tableId: defaultPolicy.id,
    },
  ]);
});

test('asked to file and rename the current Thread, the Agent does it, and the Thread list shows the change', async () => {
  const threadId = 'thread-filing-tools';
  const url = appUrl('/api/threads?threadId=' + threadId);
  const listed = async () =>
    Schema.decodeUnknownSync(
      Schema.Struct({
        topics: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
        threads: Schema.Array(
          Schema.Struct({
            threadId: Schema.String,
            title: Schema.String,
            titleFromAttachment: Schema.Boolean,
            topicId: Schema.NullOr(Schema.String),
          }),
        ),
      }),
    )(await (await fetch(url)).json());
  scriptedToolCalls.push(
    { id: 'call-topic', name: 'create_topic', arguments: '{"name":"Fleet"}' },
    {
      id: 'call-move',
      name: 'move_thread',
      arguments: `{"threadId":"${threadId}","topic":"fleet"}`,
    },
    { id: 'call-rename', name: 'rename_thread', arguments: '{"title":"Fleet restart"}' },
    undefined,
  );
  const before = modelRequests.length;

  const response = await postChat({
    threadId,
    runId: 'run-filing-tools',
    messages: [{ role: 'user', content: 'File this under Fleet and call it Fleet restart.' }],
  });
  await response.text();

  // Four model turns: three calls, then the answer.
  expect(modelRequests).toHaveLength(before + 4);
  expect(modelRequests[before]?.raw).toContain('"rename_thread"');
  const results = conversationOf(modelRequests.at(-1))
    .filter(({ role }) => role === 'tool')
    .map(({ content }) => String(content));
  expect(results).toEqual([
    '{"topic":"Fleet"}',
    `{"threadId":"${threadId}","title":"File this under Fleet and call it Fleet restart.","topic":"Fleet","moved":true}`,
    '{"title":"Fleet restart","renamed":true}',
  ]);
  const view = await listed();
  const fleet = view.topics.find(({ name }) => name === 'Fleet');
  expect(fleet).toBeDefined();
  expect(view.threads.find((row) => row.threadId === threadId)).toEqual({
    threadId,
    title: 'Fleet restart',
    titleFromAttachment: false,
    topicId: fleet?.id,
  });
  // The Policy decided each call before it started: the owner's reversible and scoped calls run.
  const log = await readStore(Effect.flatMap(ThreadStore, (store) => store.events));
  const decisions = log.flatMap(({ event }) =>
    event._tag === 'ToolCallDecided' && event.runId === 'run-filing-tools' ? [event] : [],
  );
  expect(decisions).toMatchObject(
    ['call-topic', 'call-move', 'call-rename'].map(() => ({
      toolClass: 'reversible-scoped',
      outcome: 'allow',
      rule: { source: 'default', row: 'owner-reversible-scoped' },
      tableId: defaultPolicy.id,
    })),
  );
  expect(
    log.flatMap(({ event }) =>
      event._tag === 'ThreadRenamed' && event.threadId === threadId ? [event] : [],
    ),
  ).toEqual([
    {
      _tag: 'ThreadRenamed',
      threadId,
      principal: { kind: 'owner' },
      title: 'Fleet restart',
      source: 'agent',
    },
  ]);
}, 30_000);

test('a note saved under Policy reaches another Thread after restart, with details retrieved on demand', async () => {
  const note = {
    id: 'brief',
    when: 'Writing a morning brief',
    text: 'Start with the ferry schedule.',
    profile: 'I prefer concise reports.',
  };
  scriptedToolCalls.push({ id: 'save', name: 'save_memory', arguments: JSON.stringify(note) });
  await (
    await postChat({
      threadId: 'memory-a',
      runId: 'remember',
      messages: [{ role: 'user', content: 'Remember my brief preferences.' }],
    })
  ).text();
  const log = await readStore(Effect.flatMap(ThreadStore, (store) => store.events));
  expect(log.map((row) => row.event)).toContainEqual(
    expect.objectContaining({
      _tag: 'ToolCallDecided',
      runId: 'remember',
      toolClass: 'reversible-scoped',
      outcome: 'allow',
    }),
  );
  expect(conversationOf(modelRequests.at(-1)).at(-1)?.content).toContain('"saved":true');
  await restartWithMemory(
    { model: { provider: 'Default', model: 'summary-model' } },
    'save_memory',
  );
  scriptedToolCalls.push(
    { id: 'profile', name: 'read_memory_profile', arguments: '{}' },
    { id: 'read', name: 'read_memory', arguments: '{"id":"brief"}' },
  );
  await (
    await postChat({
      threadId: 'memory-b',
      runId: 'recall',
      messages: [{ role: 'user', content: 'Prepare my brief.' }],
    })
  ).text();
  const requests = modelRequests.filter((r) => r.raw.includes('Prepare my brief.'));
  expect(requests).toHaveLength(3);
  expect(requests[0]?.raw).not.toContain(note.profile);
  expect(requests[1]?.raw).toContain(note.profile);
  expect(requests[0]?.raw).toContain(note.when);
  expect(requests[0]?.raw).not.toContain(note.text);
  expect(requests[1]?.raw).not.toContain(note.text);
  expect(requests[2]?.raw).toContain(note.text);
  const recorded = await readStore(
    Effect.flatMap(ThreadStore, (store) => store.modelCalls('recall')),
  );
  expect(
    await readStore(Effect.flatMap(ThreadStore, (store) => store.contextRequest(recorded[0].id))),
  ).toEqual(Option.some(requests[0]?.raw));
  expect(await eventually(() => modelRequests.some((r) => r.raw.includes('summary-model')))).toBe(
    true,
  );
  const summary = modelRequests.find((r) => r.raw.includes('summary-model'));
  expect(summary?.raw).toContain(note.text);
  expect(summary?.raw).not.toContain('save_memory');
  scriptedToolCalls.push({
    id: 'save-again',
    name: 'save_memory',
    arguments: JSON.stringify({ ...note, id: 'second' }),
  });
  await (
    await postChat({
      threadId: 'policy-deny',
      runId: 'deny-save',
      messages: [{ role: 'user', content: 'Save a second note.' }],
    })
  ).text();
  const decisions = await readStore(Effect.flatMap(ThreadStore, (store) => store.events));
  expect(decisions.map((row) => row.event)).toContainEqual(
    expect.objectContaining({ _tag: 'ToolCallDecided', runId: 'deny-save', outcome: 'deny' }),
  );
  await restartWithMemory(false);
  await (
    await postChat({
      threadId: 'memory-c',
      runId: 'without-memory',
      messages: [{ role: 'user', content: 'A fresh start.' }],
    })
  ).text();
  expect(modelRequests.at(-1)?.raw).not.toContain(note.profile);
  expect(modelRequests.at(-1)?.raw).not.toContain('save_memory');
  await restartWithMemory(undefined);
}, 45_000);

async function memoryTurn(id: string, content: string, tool?: string, args?: unknown) {
  if (tool) {
    scriptedToolCalls.push({ id, name: tool, arguments: JSON.stringify(args) });
  }
  const response = await postChat({
    threadId: 'thread-' + id,
    runId: id,
    messages: [{ role: 'user', content }],
  });
  await response.text();
  expect(response.status).toBe(200);
  return conversationOf(modelRequests.at(-1)).at(-1)?.content;
}

async function restartWithMemory(memory: unknown, deny?: string) {
  const configFile = join(configDirectory, 'odin.config.json');
  const original = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
  )(await readFile(configFile, 'utf8'));
  await app.close();
  await writeFile(configFile, JSON.stringify({ ...original, memory }));
  app = await startApp();
  // The store owns the Policy: the owner saves a deny from Settings, not the file.
  await saveRules(deny ? [{ tool: deny, outcome: 'deny' }] : []);
}

/** Saves `rules` as the Policy in force, as the owner does from the Policy page. */
function saveRules(rules: ReadonlyArray<Schema.Json>) {
  return readStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { tableId } = Option.getOrThrow(yield* store.policyTable);
      yield* savePolicy({ revision: tableId, rules });
    }),
  );
}

/** The Policy table the store holds now. */
const tableInForce = () =>
  readStore(
    Effect.map(
      Effect.flatMap(ThreadStore, (store) => store.policyTable),
      Option.getOrThrow,
    ),
  );

test('a restart with a changed policy section keeps the stored Policy and warns that the file differs', async () => {
  await loadThread('policy-before');
  const before = await tableInForce();
  const warn = vi.spyOn(console, 'error');
  const configFile = join(configDirectory, 'odin.config.json');
  const original = await readFile(configFile, 'utf8');
  try {
    await app.close();
    await writeFile(
      configFile,
      JSON.stringify({
        ...Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
        )(original),
        policy: { rules: [{ tool: 'search_history', outcome: 'deny' }] },
      }),
    );
    app = await startApp();
    await loadThread('policy-after');
    expect(await tableInForce()).toEqual(before);
    expect(warn).toHaveBeenCalledWith(policyFileDiffers);
  } finally {
    warn.mockRestore();
    await app.close();
    await writeFile(configFile, original);
    app = await startApp();
  }
});

test('briefs can be edited without a provider and follow instructions in order across restarts', async () => {
  await restartWithMemory(false);
  const owner = 'Taylor is my editor.';
  const decision = 'Use house style for reviews.';
  for (const [brief, text] of [
    ['memory', decision],
    ['user', owner],
  ]) {
    const read = await memoryTurn('check-' + brief, 'Check my brief', 'read_brief', { brief });
    const { revision } = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ revision: Schema.String })),
    )(read);
    expect(
      await memoryTurn('set-' + brief, text, 'update_brief', { brief, revision, text }),
    ).toContain('"saved":true');
  }
  await memoryTurn('provider-off', 'What do you know?');
  expect(modelRequests.at(-1)?.raw).not.toContain('save_memory');
  expect(modelRequests.at(-1)?.raw).toContain(owner);
  await restartWithMemory({ provider: 'markdown' });
  await memoryTurn('provider-back', 'Who edits my reports?');
  const system = String(modelRequests.at(-1)?.body.messages[0]?.content);
  expect(system).toContain(instructions);
  expect(system).toContain(owner);
  expect(system.indexOf(owner)).toBeGreaterThan(system.indexOf(instructions));
  expect(system.indexOf(decision)).toBeGreaterThan(system.indexOf(owner));
  expect(modelRequests.at(-1)?.raw).toContain('save_memory');
}, 45_000);

test('Hindsight receives only chosen calls across restarts and Policy can deny a save', async () => {
  const received: Array<string> = [];
  let saved = '';
  const bank = 'test-agent';
  const server = createHttpServer((request, response) => {
    void readBody(request).then((body) => {
      received.push(body);
      response.setHeader('content-type', 'application/json');
      if (request.url === '/v1/default/banks/test-agent/memories') {
        saved = Schema.decodeUnknownSync(
          Schema.fromJsonString(
            Schema.Struct({ items: Schema.Array(Schema.Struct({ content: Schema.String })) }),
          ),
        )(body).items[0].content;
        response.end(
          JSON.stringify({ success: true, bank_id: bank, items_count: 1, async: false }),
        );
      } else if (request.url === '/v1/default/banks/test-agent/memories/recall') {
        response.end(JSON.stringify({ results: [{ text: saved }] }));
      } else {
        response.writeHead(503);
        response.end('unavailable');
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('No test port');
    }
    const memory = { provider: 'hindsight', baseURL: 'http://127.0.0.1:' + address.port, bank };
    await restartWithMemory(memory);
    const text = 'The treasurer commutes by bicycle every morning.';
    expect(
      await memoryTurn('hs-save', 'Remember the commute.', 'hindsight_retain', { text }),
    ).toContain('"saved":true');
    expect(received).toHaveLength(1);
    expect(received[0]).not.toContain('Remember the commute.');
    await restartWithMemory(memory, 'hindsight_retain');
    const query = 'How does our finance officer get to work?';
    expect(
      await memoryTurn('hs-query', 'Help with travel.', 'hindsight_recall', { query }),
    ).toContain(text);
    expect(modelRequests.at(-2)?.raw).not.toContain(text);
    expect(modelRequests.at(-2)?.raw).not.toContain('save_memory');
    expect(received[1]).toContain(query);
    expect(
      await memoryTurn('hs-deny', 'Remember this too.', 'hindsight_retain', {
        text: 'Never stored.',
      }),
    ).toMatch(/Policy denies/i);
    expect(received).toHaveLength(2);
    expect(
      await memoryTurn('hs-unavailable', 'Summarize travel.', 'hindsight_reflect', { query }),
    ).toContain('Cannot read Hindsight');
    expect(received).toHaveLength(3);
    await restartWithMemory({ ...memory, apiKeyEnv: 'ODIN_TEST_ABSENT_BANK_KEY' });
    await memoryTurn('hs-no-key', 'Hi.');
    expect(modelRequests.at(-1)?.raw).not.toContain('hindsight_recall');
    expect(modelRequests.at(-1)?.raw).toContain('read_brief');
    expect(received).toHaveLength(3);
  } finally {
    server.close();
    await restartWithMemory(undefined);
  }
}, 45_000);

test('a follow-up compacts the oldest Input, then reopens its image on demand', async () => {
  const threadId = 'compact-files';
  const send = async (runId: string, content: unknown) => {
    const reply = await postChat({ threadId, runId, messages: [{ role: 'user', content }] });
    expect(reply.status).toBe(200);
    await reply.text();
  };
  await send('upload-image', [
    { type: 'text', content: 'Check the chart. ' + 'z'.repeat(96_000) },
    newPart('image', 'chart.png', pngBytes),
  ]);
  const before = modelRequests.length;
  scriptedToolCalls.push(undefined, {
    id: 'open',
    name: 'read_attachment',
    arguments: JSON.stringify({ id: contentId(pngBytes) }),
  });
  await send('inspect-again', 'Check the figure again.');
  const calls = modelRequests.slice(before);
  expect(calls).toHaveLength(3);
  expect(calls[0]?.raw).toContain('Check the chart.');
  expect(calls[0]?.raw).not.toContain('data:image/');
  expect(calls[1]?.raw).toContain('chart.png');
  expect(calls[1]?.raw).not.toContain('Check the chart.');
  expect(calls[1]?.raw).not.toContain('data:image/');
  expect(conversationOf(calls[2]).at(-1)).toMatchObject({
    role: 'user',
    content: expect.arrayContaining([imageUrlPart]),
  });
  const receipts = await readStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const recorded = yield* store.modelCalls('inspect-again');
      return yield* Effect.forEach(recorded, (c) =>
        store.contextRequest(c.id).pipe(Effect.map(Option.getOrThrow)),
      );
    }),
  );
  expect(receipts).toEqual(calls.map((c) => c.raw));
  await send('check-reference', 'What did you learn?');
  expect(modelRequests.at(-1)?.raw).not.toContain('data:image/');
});
