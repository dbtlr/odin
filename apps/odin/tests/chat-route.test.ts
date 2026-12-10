import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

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
  Schema.Struct({ type: Schema.String, delta: Schema.optional(Schema.String) }),
);
const decodeSseEvent = Schema.decodeUnknownSync(SseEvent);

interface ModelRequest {
  readonly authorization: string | undefined;
  readonly body: typeof ModelRequestBody.Type;
}

interface ChunkDelta {
  readonly role?: 'assistant';
  readonly content?: string;
}

const modelRequests: Array<ModelRequest> = [];
let model: Server;
let app: ViteDevServer;
let configDirectory: string;

/** One Chat Completions stream chunk, framed as a Server-Sent Event. */
function completionChunk(delta: ChunkDelta, finishReason: 'stop' | null): string {
  const chunk = {
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/** A fake model endpoint that streams `replyParts` in the Chat Completions format. */
function startFakeModel(): Promise<{ server: Server; port: number }> {
  const server = createHttpServer((request, response) => {
    void readBody(request).then((body) => {
      modelRequests.push({
        authorization: request.headers.authorization,
        body: decodeModelRequestBody(body),
      });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(completionChunk({ role: 'assistant', content: '' }, null));
      for (const part of replyParts) {
        response.write(completionChunk({ content: part }, null));
      }
      response.write(completionChunk({}, 'stop'));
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
  threadId,
  runId,
  messages,
}: {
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
      forwardedProps: {},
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
