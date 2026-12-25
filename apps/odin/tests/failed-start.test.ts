import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ThreadStore, threadStoreLayer } from '@odin/core';
import type { RunStop } from '@odin/core';
import { Deferred, Effect, Option, Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test, vi } from 'vite-plus/test';

// A Stop that waits while a Run starts, when the start then fails
// (docs/thread-store.md, "Stopping a Run"). The Agent's one Connection holds
// the start where it gathers tools, and the store loses a table the start
// reads next.

const appRoot = fileURLToPath(new URL('..', import.meta.url));

/** What the next request to the Connection waits for; with none, it fails at once. */
let connectionHold: { readonly reached: () => void; readonly released: Promise<void> } | undefined;
/** Whether the next model reply calls search_history, which asks the owner. */
let callsSearch = false;
let standIn: Server;
let app: ViteDevServer;
let directory: string;

const completionChunk = (delta: unknown, finishReason: 'stop' | 'tool_calls' | null) =>
  `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'test-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;

/** One server for the model, under `/v1`, and for a Connection that never works, under `/mcp`. */
function startStandIn(): Promise<number> {
  standIn = createHttpServer((request, response) => {
    request.resume();
    if (request.url === '/mcp') {
      const hold = connectionHold;
      connectionHold = undefined;
      hold?.reached();
      void Promise.resolve(hold?.released).then(() => response.writeHead(500).end());
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (callsSearch) {
      callsSearch = false;
      const call = { name: 'search_history', arguments: '{"query":"ferry"}' };
      response.write(
        completionChunk(
          { tool_calls: [{ index: 0, id: 'call-0', type: 'function', function: call }] },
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
  return new Promise((resolve) => {
    standIn.listen(0, '127.0.0.1', () => {
      const address = standIn.address();
      if (address === null || typeof address === 'string') {
        throw new Error('The stand-in is not listening on a TCP port');
      }
      resolve(address.port);
    });
  });
}

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const origin = `http://127.0.0.1:${await startStandIn()}`;
  directory = await mkdtemp(join(tmpdir(), 'odin-failed-start-'));
  const configFile = join(directory, 'odin.config.json');
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model: {
          provider: 'openai-compatible',
          baseURL: `${origin}/v1`,
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
        connections: ['slow'],
      },
      connections: [{ name: 'slow', http: { url: `${origin}/mcp` } }],
      policy: { rules: [{ tool: 'search_history', outcome: 'ask' }] },
      store: { file: join(directory, 'odin.db') },
    }),
  );
  process.env['ODIN_CONFIG'] = configFile;
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
});

afterAll(async () => {
  vi.restoreAllMocks();
  await app.close();
  standIn.closeAllConnections();
  await new Promise((resolve) => {
    standIn.close(resolve);
  });
  await rm(directory, { recursive: true });
  delete process.env['ODIN_CONFIG'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
});

function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(new URL(path, app.resolvedUrls?.local[0]), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

const postChat = (threadId: string, runId: string) =>
  post('/api/chat', {
    threadId,
    runId,
    messages: [{ id: 'message-0', role: 'user', content: 'Where does the ferry leave from?' }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  });

/** Runs `program` on the store through a second connection to the app's file. */
function inStore<A, E>(program: Effect.Effect<A, E, ThreadStore>): Promise<A> {
  return Effect.runPromise(
    program.pipe(Effect.provide(threadStoreLayer({ file: join(directory, 'odin.db') }))),
  );
}

const endOf = (runId: string) =>
  inStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const run = Option.getOrUndefined(yield* store.run(runId));
      return { status: run?.status, reason: yield* store.failureReason(runId) };
    }),
  );

/** Whether a Stop waits on the handle the server, which shares this process, keeps for `runId`. */
function stopWaits(runId: string): boolean {
  const shared: typeof globalThis & { [key: symbol]: Map<string, RunStop> | undefined } =
    globalThis;
  const handle = shared[Symbol.for('@odin/odin/live-runs')]?.get(runId);
  return handle !== undefined && Effect.runSync(Deferred.isDone(handle.requested));
}

/** A held start's release, set by its Promise executor. */
interface HeldStart {
  release?: () => void;
}

/**
 * Starts a Run with `start`, sends a Stop while the start gathers tools, and
 * then fails the start's next read of the store. With `refuseStop`, the store
 * refuses to record the Stop too.
 */
async function stopFailingStart({
  threadId,
  runId,
  start,
  refuseStop = false,
}: {
  readonly threadId: string;
  readonly runId: string;
  readonly start: () => Promise<Response>;
  readonly refuseStop?: boolean;
}) {
  const hold: HeldStart = {};
  const released = new Promise<void>((resolve) => {
    hold.release = resolve;
  });
  const gathering = new Promise<void>((resolve) => {
    connectionHold = { reached: resolve, released };
  });
  const db = new DatabaseSync(join(directory, 'odin.db'));
  try {
    const started = start();
    await gathering;
    const stopping = post('/api/chat/cancel', { runId, threadId }, AbortSignal.timeout(10_000));
    await vi.waitFor(() => expect(stopWaits(runId)).toBe(true), 5000);
    db.exec('ALTER TABLE agent_sections RENAME TO agent_sections_away');
    if (refuseStop) {
      db.exec(
        "CREATE TRIGGER reject_stop BEFORE INSERT ON events WHEN NEW.type = 'RunStopped' BEGIN SELECT RAISE(ABORT, 'reject stop append'); END;",
      );
    }
    hold.release?.();
    const [answer, stop] = await Promise.all([started, stopping]);
    return { started: answer.status, stop };
  } finally {
    hold.release?.();
    db.exec('DROP TRIGGER IF EXISTS reject_stop');
    db.exec('ALTER TABLE agent_sections_away RENAME TO agent_sections');
    db.close();
  }
}

/** Sends the Thread another message, which a Run still in progress would refuse. */
async function expectFree(threadId: string) {
  const next = await postChat(threadId, `${threadId}-next`);
  expect(next.status).toBe(200);
  await next.text();
}

test('a Stop that waits while a chat message’s Run starts is answered when the start fails, and the Run is stopped', async () => {
  const { started, stop } = await stopFailingStart({
    threadId: 'chat',
    runId: 'chat-run',
    start: () => postChat('chat', 'chat-run'),
  });

  expect(started).toBe(500);
  expect(stop.status).toBe(204);
  expect(await endOf('chat-run')).toMatchObject({ status: 'stopped' });
  await expectFree('chat');
});

test('a Stop the store refuses after a failed start says why, and the Run is failed', async () => {
  const { stop } = await stopFailingStart({
    threadId: 'refused',
    runId: 'refused-run',
    start: () => postChat('refused', 'refused-run'),
    refuseStop: true,
  });

  expect(stop.status).toBe(500);
  const { error } = Schema.decodeUnknownSync(Schema.Struct({ error: Schema.String }))(
    await stop.json(),
  );
  expect(await endOf('refused-run')).toEqual({ status: 'failed', reason: error });
  await expectFree('refused');
});

test('a Stop that waits while an answered Run continues is answered when it cannot continue', async () => {
  callsSearch = true;
  await (await postChat('answered', 'answered-run')).text();
  const [approval] = await inStore(
    Effect.flatMap(ThreadStore, (store) => store.approvals('answered')),
  );

  const { stop } = await stopFailingStart({
    threadId: 'answered',
    runId: 'answered-run',
    start: () =>
      post('/api/chat/approval', {
        threadId: 'answered',
        approvalId: approval?.id,
        answer: 'approved',
      }),
  });

  expect(stop.status).toBe(204);
  expect(await endOf('answered-run')).toMatchObject({ status: 'stopped' });
  await expectFree('answered');
});

test('a Stop that waits while a Request’s Run starts is answered when the start fails', async () => {
  await inStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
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
        requestId: 'request',
        keyHash: 'hash-1',
        agentName: 'Odin',
        threadId: 'request',
        inputId: 'request-input',
        runId: 'request-failed',
        text: 'When does the ferry leave?',
        inForce: {
          sections: { identity: 'e1', instructions: 'e2', model: 'e3', phrases: 'e4' },
          model: { provider: 'Default', model: 'test-model' },
          serverVersion: '0.0.0',
        },
      });
      yield* store.execute({ _tag: 'FailRun', runId: 'request-failed', reason: 'Cut off.' });
    }),
  );

  const { stop } = await stopFailingStart({
    threadId: 'request',
    runId: 'request-run',
    start: () =>
      post('/api/requests/again', {
        threadId: 'request',
        inputId: 'request-input',
        runId: 'request-run',
      }),
  });

  expect(stop.status).toBe(204);
  expect(await endOf('request-run')).toMatchObject({ status: 'stopped' });
  await expectFree('request');
});
