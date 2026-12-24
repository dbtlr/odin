import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ThreadStore, runWaitingNotice, threadStoreLayer } from '@odin/core';
import { Effect, Option, Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

// The owner's answer to an Approval over HTTP (docs/thread-store.md, "Waiting
// for the owner"). The configuration pins search_history to ask, so a Run
// that calls it waits for the owner.

const appRoot = fileURLToPath(new URL('..', import.meta.url));

/** One model request as the stand-in received it, and when. */
interface ModelRequest {
  readonly body: string;
  readonly at: number;
}

const modelRequests: Array<ModelRequest> = [];
/** Whether each next reply calls search_history, in arrival order; a reply with none answers in text. */
const callsSearch: Array<boolean> = [];
let model: Server;
let app: ViteDevServer;
let directory: string;

function completionChunk(delta: unknown, finishReason: 'stop' | 'tool_calls' | null): string {
  const chunk = {
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A model stand-in that calls search_history when asked to, and otherwise answers "Found it." */
function startFakeModel(): Promise<{ server: Server; port: number }> {
  const server = createHttpServer((request, response) => {
    void readBody(request).then((body) => {
      modelRequests.push({ body, at: Date.now() });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (callsSearch.shift() === true) {
        response.write(
          completionChunk(
            {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-0',
                  type: 'function',
                  function: { name: 'search_history', arguments: '{"query":"ferry"}' },
                },
              ],
            },
            null,
          ),
        );
        response.write(completionChunk({}, 'tool_calls'));
      } else {
        response.write(completionChunk({ role: 'assistant', content: 'Found it.' }, null));
        response.write(completionChunk({}, 'stop'));
      }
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

beforeAll(async () => {
  const fake = await startFakeModel();
  model = fake.server;
  directory = await mkdtemp(join(tmpdir(), 'odin-approval-route-'));
  const configFile = join(directory, 'odin.config.json');
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model: {
          provider: 'openai-compatible',
          baseURL: `http://127.0.0.1:${fake.port}/v1`,
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
      },
      store: { file: join(directory, 'odin.db') },
      policy: { rules: [{ tool: 'search_history', outcome: 'ask' }] },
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
  await rm(directory, { recursive: true });
  delete process.env['ODIN_CONFIG'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
});

function appUrl(path: string): URL {
  const url = app.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error('The Odin app has no local URL');
  }
  return new URL(path, url);
}

function post(path: string, body: unknown): Promise<Response> {
  return fetch(appUrl(path), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** Sends a chat message that starts Run `runId` on `threadId`, and reads its stream to the end. */
async function chat(threadId: string, runId: string, content: string) {
  const response = await post('/api/chat', {
    threadId,
    runId,
    messages: [{ id: 'message-0', role: 'user', content }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  });
  return { status: response.status, body: await response.text() };
}

/** One Server-Sent Event's payload, with the fields these tests read. */
const decodeSseEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      name: Schema.optional(Schema.String),
      content: Schema.optional(Schema.String),
      value: Schema.optional(
        Schema.Struct({
          runId: Schema.optional(Schema.String),
          approvals: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    }),
  ),
);

/** The payloads of a Server-Sent Events body. */
function sseEvents(body: string) {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => decodeSseEvent(line.slice('data: '.length)));
}

/** Reads the store through a second connection to the app's file. */
function readStore<A, E>(program: Effect.Effect<A, E, ThreadStore>): Promise<A> {
  return Effect.runPromise(
    program.pipe(Effect.provide(threadStoreLayer({ file: join(directory, 'odin.db') }))),
  );
}

const runStatus = (runId: string) =>
  readStore(
    Effect.flatMap(ThreadStore, (store) =>
      Effect.map(
        store.run(runId),
        Option.map(({ status }) => status),
      ),
    ),
  );

/** Parks Run `runId` on Thread `threadId` on an Approval of search_history, and answers its id. */
async function park(threadId: string, runId: string) {
  callsSearch.push(true);
  const { body } = await chat(threadId, runId, 'Where does the ferry leave from?');
  const events = sseEvents(body);
  return { events, approvalId: events.at(-1)?.value?.approvals?.[0] ?? '' };
}

/** Reads a stream until the end and answers its events. */
async function follow(liveOutput: string) {
  const response = await fetch(
    appUrl(`/api/chat?offset=-1&runId=${encodeURIComponent(liveOutput)}`),
  );
  return sseEvents(await response.text());
}

test('a Run that asks waits, its stream ends with the waiting notice and no error, and the Thread shows what it waits on', async () => {
  const { events, approvalId } = await park('thread-wait', 'run-wait');

  expect(events.at(-1)).toMatchObject({
    type: 'CUSTOM',
    name: runWaitingNotice,
    value: { runId: 'run-wait', approvals: [approvalId] },
  });
  expect(events.some(({ type }) => type === 'RUN_ERROR')).toBe(false);
  expect(await runStatus('run-wait')).toEqual(Option.some('waiting'));

  const loaded = await (await fetch(appUrl('/api/chat?threadId=thread-wait'))).json();
  expect(loaded).toMatchObject({
    activeRun: null,
    interrupts: {
      runId: 'run-wait',
      pending: [
        {
          id: approvalId,
          reason: 'approval',
          message: expect.stringContaining('ferry'),
          toolCallId: expect.stringMatching(/^call_[0-9a-f]{24}$/),
          metadata: {
            toolName: 'search_history',
            request: expect.any(String),
            approve: expect.any(String),
            deny: expect.any(String),
            why: { source: 'policy', rule: { source: 'file', rule: 1 } },
            requestedAt: expect.any(String),
          },
        },
      ],
    },
  });
  const view = await (await fetch(appUrl('/api/threads?threadId=thread-wait'))).json();
  expect(view.transcript).toMatchObject([
    {
      runId: 'run-wait',
      status: 'waiting',
      approvals: [{ id: approvalId, toolName: 'search_history', state: 'waiting' }],
    },
  ]);
  expect(view.threads).toContainEqual(
    expect.objectContaining({
      threadId: 'thread-wait',
      latest: expect.objectContaining({ status: 'waiting' }),
    }),
  );
});

test('a Thread whose Run waits takes no new message and cannot be settled, with answers that say it waits for the owner', async () => {
  await park('thread-busy', 'run-busy');
  const before = modelRequests.length;

  const sent = await chat('thread-busy', 'run-busy-2', 'Hello again.');
  const settle = await post('/api/threads', { action: 'settle', threadId: 'thread-busy' });

  expect(sent.status).toBe(409);
  expect(JSON.parse(sent.body).error).toContain('waiting for your answer');
  expect(settle.status).toBe(409);
  expect((await settle.json()).error).toContain('waiting for your answer');
  expect(modelRequests).toHaveLength(before);
});

test('an answer given at once continues the Run in the same request, with no wait beyond the model’s own', async () => {
  const { approvalId } = await park('thread-answer', 'run-answer');
  const before = modelRequests.length;

  const askedAt = Date.now();
  const answered = await post('/api/chat/approval', {
    threadId: 'thread-answer',
    approvalId,
    answer: 'approved',
  });

  expect(answered.status).toBe(200);
  const { activeRun } = await answered.json();
  expect(activeRun).toEqual({ runId: expect.any(String), run: 'run-answer' });
  expect(activeRun.runId).not.toBe('run-answer');
  const events = await follow(activeRun.runId);
  expect(events.find(({ type }) => type === 'TOOL_CALL_RESULT')).toMatchObject({
    content: expect.stringMatching(/^The owner approved this tool call at /),
  });
  expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED' });
  // The continuation's Model call went out with no timer between it and the answer.
  expect(modelRequests).toHaveLength(before + 1);
  expect((modelRequests.at(-1)?.at ?? Infinity) - askedAt).toBeLessThan(1000);
  expect(await runStatus('run-answer')).toEqual(Option.some('completed'));
});

test('a declined call is refused, and a second answer, an unknown Approval and a bad body are refused without recording anything', async () => {
  const { approvalId } = await park('thread-decline', 'run-decline');

  const declined = await post('/api/chat/approval', {
    threadId: 'thread-decline',
    approvalId,
    answer: 'declined',
  });
  const { activeRun } = await declined.json();
  const events = await follow(activeRun.runId);
  const again = await post('/api/chat/approval', {
    threadId: 'thread-decline',
    approvalId,
    answer: 'approved',
  });
  const elsewhere = await post('/api/chat/approval', {
    threadId: 'thread-wait',
    approvalId,
    answer: 'approved',
  });
  const unknown = await post('/api/chat/approval', {
    threadId: 'thread-decline',
    approvalId: 'no-such-approval',
    answer: 'approved',
  });
  const bad = await post('/api/chat/approval', '{"threadId":"thread-decline","answer":"maybe"}');

  expect(declined.status).toBe(200);
  expect(events.find(({ type }) => type === 'TOOL_CALL_RESULT')).toMatchObject({
    content: expect.stringMatching(
      /^The owner declined this tool call at .+, so Odin did not run it\.$/,
    ),
  });
  expect(again.status).toBe(409);
  expect((await again.json()).error).toBe(
    'This Approval was already answered: the owner declined it.',
  );
  expect(elsewhere.status).toBe(404);
  expect(unknown.status).toBe(404);
  expect(bad.status).toBe(400);
});

test('Stop ends a waiting Run and retires its Approval, and a late answer is refused', async () => {
  const { approvalId } = await park('thread-stop', 'run-stop');

  const stopped = await post('/api/chat/cancel', { runId: 'run-stop', threadId: 'thread-stop' });
  const late = await post('/api/chat/approval', {
    threadId: 'thread-stop',
    approvalId,
    answer: 'approved',
  });

  expect(stopped.status).toBe(204);
  expect(await runStatus('run-stop')).toEqual(Option.some('stopped'));
  expect(late.status).toBe(409);
  expect((await late.json()).error).toBe(
    'Run run-stop is no longer waiting for this Approval: it stopped.',
  );
  const view = await (await fetch(appUrl('/api/threads?threadId=thread-stop'))).json();
  expect(view.transcript).toMatchObject([
    { status: 'stopped', approvals: [{ id: approvalId, state: 'retired' }] },
  ]);
  const loaded = await (await fetch(appUrl('/api/chat?threadId=thread-stop'))).json();
  expect(loaded.interrupts).toBeNull();
});

test('a stop the store refuses leaves a waiting Run waiting for its answer', async () => {
  const { approvalId } = await park('thread-stop-refused', 'run-stop-refused');
  const db = new DatabaseSync(join(directory, 'odin.db'));
  db.exec(
    "CREATE TRIGGER reject_stop BEFORE INSERT ON events WHEN NEW.type = 'RunStopped' BEGIN SELECT RAISE(ABORT, 'reject stop append'); END;",
  );

  let stopped: Response;
  try {
    stopped = await post('/api/chat/cancel', {
      runId: 'run-stop-refused',
      threadId: 'thread-stop-refused',
    });
  } finally {
    db.exec('DROP TRIGGER reject_stop');
    db.close();
  }

  expect(stopped.status).toBe(500);
  expect(await runStatus('run-stop-refused')).toEqual(Option.some('waiting'));
  const answer = await post('/api/chat/approval', {
    threadId: 'thread-stop-refused',
    approvalId,
    answer: 'declined',
  });
  expect(answer.status).toBe(200);
  await follow((await answer.json()).activeRun.runId);
});

test('Undo returns only the automatic settling the client saw', async () => {
  const threadId = 'thread-undo';
  const { approvalId } = await park(threadId, 'run-undo');
  const response = await post('/api/chat/approval', { threadId, approvalId, answer: 'declined' });
  await follow((await response.json()).activeRun.runId);
  const decodeRows = Schema.decodeUnknownSync(
    Schema.Struct({
      threads: Schema.Array(
        Schema.Struct({
          threadId: Schema.String,
          settledAt: Schema.NullOr(Schema.String),
          autoSettledSequence: Schema.optionalKey(Schema.Number),
        }),
      ),
    }),
  );
  const getRow = async () => {
    const view = decodeRows(await (await fetch(appUrl('/api/threads'))).json());
    return view.threads.find((row) => row.threadId === threadId)!;
  };
  const row = await getRow();
  expect(row).toMatchObject({
    settledAt: expect.any(String),
    autoSettledSequence: expect.any(Number),
  });
  const undo = (autoSettledSequence: number) =>
    post('/api/threads', { action: 'return', threadId, autoSettledSequence });
  expect((await undo(row.autoSettledSequence! - 1)).status).toBe(200);
  expect(await getRow()).toEqual(row);
  expect((await undo(0)).status).toBe(400);
  expect((await undo(row.autoSettledSequence!)).status).toBe(200);
  expect((await getRow()).settledAt).toBeNull();
});
