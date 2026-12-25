import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, IncomingHttpHeaders, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ThreadStore, threadStoreLayer } from '@odin/core';
import { Effect, Option } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { executionLink, ntfyChannel, threadLink } from '../src/server/notifications.ts';

// A notification when an Approval is recorded (docs/configuration.md,
// "Notifications"). The configuration pins search_history to ask and points
// ntfy at a loopback stand-in that records what it is sent.

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const origin = 'https://odin.example.ts.net';
const password = 'correct horse battery';
const isolate = (text: string) => `\u2068${text}\u2069`;

interface Published {
  readonly headers: IncomingHttpHeaders;
  readonly body: unknown;
}

const published: Array<Published> = [];
/** The status the ntfy stand-in answers with. */
let ntfyStatus = 200;
/** What the model stand-in searches for. */
let query = 'ferry';
let model: Server;
let ntfy: Server;
let ntfyUrl: string;
let modelUrl: string;
let app: ViteDevServer | undefined;
const directories: Array<string> = [];

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('The stand-in is not listening on a TCP port');
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function completionChunk(delta: unknown, finishReason: 'tool_calls' | null): string {
  const chunk = {
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/** A model stand-in whose every reply calls search_history, which the Policy asks about. */
function fakeModel(): Server {
  return createHttpServer((request, response) => {
    void readBody(request).then(() => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(
        completionChunk(
          {
            tool_calls: [
              {
                index: 0,
                id: 'call-0',
                type: 'function',
                function: { name: 'search_history', arguments: JSON.stringify({ query }) },
              },
            ],
          },
          null,
        ),
      );
      response.write(completionChunk({}, 'tool_calls'));
      response.end('data: [DONE]\n\n');
    });
  });
}

/** An ntfy stand-in that records each publish and answers with `ntfyStatus`. */
function fakeNtfy(): Server {
  return createHttpServer((request, response) => {
    void readBody(request).then((body) => {
      published.push({ headers: request.headers, body: JSON.parse(body) });
      response.writeHead(ntfyStatus, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
}

beforeAll(async () => {
  model = fakeModel();
  ntfy = fakeNtfy();
  modelUrl = await listen(model);
  ntfyUrl = await listen(ntfy);
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';
  process.env['ODIN_TEST_NTFY_TOKEN'] = 'test-ntfy-token';
  process.env['ODIN_ORIGIN'] = origin;
  process.env['ODIN_OWNER_PASSWORD'] = password;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
});

afterAll(async () => {
  await Promise.all(
    [model, ntfy].map(
      (server) =>
        new Promise((done) => {
          server.close(done);
        }),
    ),
  );
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true })));
  delete process.env['ODIN_CONFIG'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
  delete process.env['ODIN_TEST_NTFY_TOKEN'];
  delete process.env['ODIN_ORIGIN'];
  delete process.env['ODIN_OWNER_PASSWORD'];
});

/** Gives a notification that would be sent time to arrive. */
function settle() {
  return new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
}

/** Starts the app on a fresh store, with `notification` as the config's section when given. */
async function startApp(notification?: unknown) {
  const directory = await mkdtemp(join(tmpdir(), 'odin-notification-'));
  directories.push(directory);
  const configFile = join(directory, 'odin.config.json');
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model: {
          provider: 'openai-compatible',
          baseURL: `${modelUrl}/v1`,
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
      },
      store: { file: join(directory, 'odin.db') },
      compaction: { windows: [{ provider: 'Default', model: 'test-model', tokens: 128_000 }] },
      policy: { rules: [{ tool: 'search_history', outcome: 'ask' }] },
      notification,
    }),
  );
  process.env['ODIN_CONFIG'] = configFile;
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
  const url = app.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error('The Odin app has no local URL');
  }
  return { url, store: join(directory, 'odin.db') };
}

const ntfySection = () => ({
  ntfy: { url: ntfyUrl, topic: 'odin-approvals', tokenEnv: 'ODIN_TEST_NTFY_TOKEN' },
});

/** Logs in, as a server with a public address requires. Its cookie travels over HTTPS alone. */
async function logIn(url: string): Promise<string> {
  const response = await fetch(new URL('/api/login', url), {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  expect(response.status).toBe(204);
  const cookie = response.headers.get('set-cookie') ?? '';
  expect(cookie).toMatch(/^__Host-odin_login=[\w-]{43}; .*; Secure$/);
  return cookie.split(';')[0] ?? '';
}

/** Sends a message that parks Run `runId` on Thread `threadId` on an Approval, read to its end. */
async function park(url: string, threadId: string, runId: string) {
  const response = await fetch(new URL('/api/chat', url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: await logIn(url) },
    body: JSON.stringify({
      threadId,
      runId,
      messages: [{ id: 'message-0', role: 'user', content: 'Where does the ferry leave from?' }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  expect(response.status).toBe(200);
  await response.text();
}

function runStatus(file: string, runId: string) {
  return Effect.runPromise(
    Effect.flatMap(ThreadStore, (store) =>
      Effect.map(
        store.run(runId),
        Option.map(({ status }) => status),
      ),
    ).pipe(Effect.provide(threadStoreLayer({ file }))),
  );
}

test('an Approval sends one notification, with the Agent’s name, the Thread’s title, the request and a link to the Thread', async () => {
  ntfyStatus = 200;
  published.length = 0;
  const { url } = await startApp(ntfySection());

  await park(url, 'thread-notify', 'run-notify');

  await vi.waitFor(() => expect(published).toHaveLength(1));
  expect(published[0]?.headers['authorization']).toBe('Bearer test-ntfy-token');
  expect(published[0]?.body).toEqual({
    topic: 'odin-approvals',
    title: 'Odin needs your approval',
    message: `${isolate('Where does the ferry leave from?')}\nSearch your Threads for “${isolate('ferry')}”?`,
    click: `${origin}/chat?thread=thread-notify`,
  });
  // Once per Approval: the page's next reads record nothing new and send nothing.
  await fetch(new URL('/api/threads?threadId=thread-notify', url), {
    headers: { cookie: await logIn(url) },
  });
  await settle();
  expect(published).toHaveLength(1);
});

test('a notification carries the cut request, never the complete arguments', async () => {
  ntfyStatus = 200;
  published.length = 0;
  query = `${'x'.repeat(60)} and the part the request cuts`;
  try {
    const { url } = await startApp(ntfySection());
    await park(url, 'thread-long', 'run-long');
    await vi.waitFor(() => expect(published).toHaveLength(1));
  } finally {
    query = 'ferry';
  }
  expect(published[0]?.body).toMatchObject({
    message: `${isolate('Where does the ferry leave from?')}\nSearch your Threads for “${isolate(`${'x'.repeat(60)}…`)}”?`,
  });
  expect(JSON.stringify(published)).not.toContain('the part the request cuts');
});

test('a send that fails logs a warning and leaves the Run waiting', async () => {
  ntfyStatus = 500;
  published.length = 0;
  const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { url, store } = await startApp(ntfySection());

  await park(url, 'thread-fail', 'run-fail');

  await vi.waitFor(() =>
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not send the ntfy notification'),
    ),
  );
  expect(published).toHaveLength(1);
  expect(await runStatus(store, 'run-fail')).toEqual(Option.some('waiting'));
});

test('a token that cannot be sent warns for each Approval, by its variable’s name, and the notifier keeps going', async () => {
  published.length = 0;
  const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const token = process.env['ODIN_TEST_NTFY_TOKEN'];
  process.env['ODIN_TEST_NTFY_TOKEN'] = 's3cret-\ntoken';
  try {
    const { url, store } = await startApp(ntfySection());

    await park(url, 'thread-bad-token-1', 'run-bad-token-1');
    await park(url, 'thread-bad-token-2', 'run-bad-token-2');

    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    for (const [message] of warn.mock.calls) {
      expect(message).toContain('ODIN_TEST_NTFY_TOKEN');
      expect(message).not.toContain('s3cret');
    }
    expect(published).toHaveLength(0);
    expect(await runStatus(store, 'run-bad-token-2')).toEqual(Option.some('waiting'));
  } finally {
    process.env['ODIN_TEST_NTFY_TOKEN'] = token;
  }
});

test('with no notification section, an Approval sends nothing and warns of nothing', async () => {
  published.length = 0;
  const warn = vi.spyOn(console, 'error');
  const { url, store } = await startApp();

  await park(url, 'thread-quiet', 'run-quiet');
  await settle();

  expect(await runStatus(store, 'run-quiet')).toEqual(Option.some('waiting'));
  expect(published).toHaveLength(0);
  expect(warn).not.toHaveBeenCalled();
});

test('a notification section the server cannot read logs one warning that names the field, sends nothing, and Runs still work', async () => {
  published.length = 0;
  const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { url, store } = await startApp({ ntfy: { url: ntfyUrl, topic: 'odin approvals' } });

  await park(url, 'thread-unread', 'run-unread');
  await settle();

  expect(await runStatus(store, 'run-unread')).toEqual(Option.some('waiting'));
  expect(published).toHaveLength(0);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('["notification"]["ntfy"]["topic"]'));
});

/** An ntfy stand-in that answers each publish with `status`, or never answers when `status` is null. */
async function standIn(status: number | null) {
  const server = createHttpServer((request, response) => {
    void readBody(request).then(() => {
      if (status !== null) {
        response.writeHead(status);
        response.end();
      }
    });
  });
  const url = await listen(server);
  return {
    url,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
}

/** `base` with a user name, a password and ntfy's `?auth=` query in it. */
function withSecrets(base: string): string {
  const url = new URL(base);
  url.username = 'odin';
  url.password = 's3cret-pass';
  url.search = '?auth=s3cret-query';
  return url.href;
}

test('a failed send’s warning names only the server’s origin, never its user name, password, query or token', async () => {
  const notice = { title: 'Odin needs your approval', body: 'Move it?' };
  const env = { ODIN_TEST_NTFY_TOKEN: 's3cret-token' };
  const warningOf = async (url: string) => {
    const exit = await Effect.runPromiseExit(
      ntfyChannel({ url, topic: 'odin-approvals', tokenEnv: 'ODIN_TEST_NTFY_TOKEN' }, env, {
        timeoutMs: 200,
      }).send(notice),
    );
    return exit._tag === 'Failure' ? String(exit.cause) : 'sent';
  };
  const closed = await standIn(200);
  await closed.close();
  const servers = await Promise.all([standIn(401), standIn(500), standIn(null)]);

  const warnings = await Promise.all(
    [closed, ...servers].flatMap(({ url }) => [
      warningOf(withSecrets(url)),
      warningOf(`${url}/?auth=s3cret-query`),
    ]),
  );
  await Promise.all(servers.map((server) => server.close()));

  for (const warning of warnings) {
    expect(warning).not.toBe('sent');
    expect(warning).not.toMatch(/s3cret|odin@/);
  }
  // Each server's second send has only the query, so it reaches the server.
  const [unreachable, , , refused, , failed, , silent] = warnings;
  expect(unreachable).toContain(new URL(closed.url).origin);
  expect(refused).toContain('401');
  expect(failed).toContain('500');
  expect(silent).toContain('did not answer');
});

test('a token that cannot be sent as a header fails the send with a sentence that names its variable, not its value', async () => {
  const server = await standIn(200);
  const failure = await Effect.runPromise(
    Effect.flip(
      ntfyChannel(
        { url: server.url, topic: 'odin-approvals', tokenEnv: 'ODIN_TEST_NTFY_TOKEN' },
        { ODIN_TEST_NTFY_TOKEN: 's3cret-\ntoken' },
      ).send({ title: 'Odin needs your approval', body: 'Move it?' }),
    ),
  );
  await server.close();

  expect(failure.message).toContain('ODIN_TEST_NTFY_TOKEN');
  expect(failure.message).not.toMatch(/s3cret|token\b.*\n/);
});

test('the link opens the Thread at the public address, and there is no link without one', () => {
  expect(threadLink('https://odin.example.ts.net/', 'a1')).toBe(
    'https://odin.example.ts.net/chat?thread=a1',
  );
  expect(threadLink('https://odin.example.ts.net', '123')).toBe(
    'https://odin.example.ts.net/chat?thread=%22123%22',
  );
  expect(threadLink(undefined, 'a1')).toBeUndefined();
  expect(threadLink('', 'a1')).toBeUndefined();
});

test('an execution’s Approval links to its run page under Schedules, never to its private history', () => {
  expect(executionLink('https://odin.example.ts.net', 'disk-check', 'x1')).toBe(
    'https://odin.example.ts.net/chat?schedules=true&schedule=disk-check&page=run&run=x1',
  );
  expect(executionLink(undefined, 'disk-check', 'x1')).toBeUndefined();
});
