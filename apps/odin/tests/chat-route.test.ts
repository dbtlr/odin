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
    }),
  );
  process.env['ODIN_CONFIG'] = configFile;
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';

  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
});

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
