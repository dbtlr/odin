import { createServer as createHttpServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { expect, test, beforeAll, afterAll, beforeEach, afterEach } from 'vite-plus/test';
import { Effect, Schema } from 'effect';
import { ThreadStore, threadStoreLayer } from '@odin/core';

const root = fileURLToPath(new URL('..', import.meta.url));
const requests: Array<{ method?: string; url?: string; auth?: string; body: string }> = [];
const available = JSON.stringify({ data: [{ id: 'm1' }] });
let catalog = available;
let delayList: (() => Promise<void>) | undefined;
const gateway = createHttpServer((req, res) => {
  const body: Array<Buffer> = [];
  req.on('data', (chunk: Buffer) => body.push(chunk));
  req.on('end', () => {
    requests.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization,
      body: Buffer.concat(body).toString(),
    });
    if (req.url === '/v1/models') {
      res.setHeader('content-type', 'application/json');
      const wait = delayList;
      delayList = undefined;
      if (wait) {
        void wait().then(() => res.end(catalog));
      } else {
        res.end(catalog);
      }
      return;
    }
    res.setHeader('content-type', 'text/event-stream');
    res.end(
      'data: {"id":"test","object":"chat.completion.chunk","created":1,"model":"m1","choices":[{"index":0,"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    );
  });
});
let directory: string;
let app: ViteDevServer;
async function start(name: string, offer = true) {
  const address = gateway.address();
  if (!address || typeof address === 'string') {
    throw new Error('No port');
  }
  const path = join(directory, 'odin.config.json');
  await writeFile(
    path,
    JSON.stringify({
      agent: {
        name,
        instructions: 'Be brief.',
        model: {
          provider: 'openai-compatible',
          baseURL: 'http://127.0.0.1:9/v1',
          model: 'initial',
          apiKeyEnv: 'EXAMPLE_KEY',
        },
        phrases: { thinking: ['Considering…', 'x'.repeat(31)] },
      },
      providers: offer
        ? [
            {
              name: 'Gateway',
              baseURL: 'http://127.0.0.1:' + address.port + '/v1/',
              apiKeyEnv: 'ODIN_SETTINGS_TEST_KEY',
            },
          ]
        : [],
      store: { file: join(directory, 'odin.db') },
    }),
  );
  process.env['ODIN_CONFIG'] = path;
  app = await createServer({ root, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
}
beforeAll(async () => {
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  process.env['ODIN_SETTINGS_TEST_KEY'] = 'fake-test-key';
});
afterAll(() => {
  gateway.close();
  delete process.env['ODIN_SETTINGS_TEST_KEY'];
});
beforeEach(async () => {
  catalog = available;
  directory = await mkdtemp(join(tmpdir(), 'odin-settings-'));
  await start('Odin');
});
afterEach(async () => {
  await app.close();
  delete process.env['ODIN_CONFIG'];
  await rm(directory, { recursive: true });
});
function request(path = '/api/agent/settings', init?: RequestInit) {
  return fetch(new URL(path, app.resolvedUrls?.local[0]), init);
}
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    revisions: Schema.Struct({
      identity: Schema.String,
      instructions: Schema.String,
      model: Schema.String,
      phrases: Schema.String,
    }),
    identity: Schema.Struct({
      name: Schema.String,
      avatarUrl: Schema.optional(Schema.String),
    }),
    instructions: Schema.String,
    providers: Schema.Array(Schema.String),
    model: Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      checkedAt: Schema.optional(Schema.String),
    }),
    phrases: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  }),
);
async function settings() {
  const response = await request();
  expect(response.status).toBe(200);
  return decode(await response.json());
}
test('the first open seeds all sections, dropping overlong phrases without losing the list', async () => {
  const current = await settings();
  expect(current).toMatchObject({
    identity: { name: 'Odin' },
    instructions: 'Be brief.',
    providers: ['Default', 'Gateway'],
    model: { provider: 'Default', model: 'initial' },
    phrases: {
      thinking: ['Considering…'],
      replying: [],
      waiting: [],
      'waiting.approval': [],
      'waiting.question': [],
      'waiting.secret': [],
    },
  });
  expect(new Set(Object.values(current.revisions)).size).toBe(4);
});

function save(section: string, revision: string, value: unknown) {
  return request('/api/agent/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ section, revision, value }),
  });
}
test('independent drafts survive a restart and a stale save leaves the new text intact', async () => {
  const { revisions, phrases } = await settings();
  const change = await save('instructions', revisions.instructions, 'In German.');
  expect(change.status).toBe(200);
  expect((await save('instructions', revisions.instructions, 'Stale')).status).toBe(409);
  const family = '👨‍👩‍👧';
  const invalid = await save('phrases', revisions.phrases, {
    ...phrases,
    thinking: [family.repeat(31)],
  });
  expect(invalid.status).toBe(400);
  const valid = await save('phrases', revisions.phrases, {
    ...phrases,
    thinking: [' ' + family.repeat(30) + ' ', '  '],
  });
  expect(valid.status).toBe(200);
  await app.close();
  await start('Edited JSON');
  const saved = await settings();
  expect(saved.instructions).toBe('In German.');
  expect(saved.phrases.thinking).toEqual([family.repeat(30)]);
  expect(saved.identity.name).toBe('Odin');
  expect(saved.revisions.identity).toBe(revisions.identity);
});

test('Identity applies a rename and uploaded image to chat, retaining both after a refused edit', async () => {
  const { revisions } = await settings();
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const next = { name: 'Mira', image: 'data:image/png;base64,' + png };
  for (const value of [
    { ...next, color: '#fff' },
    { ...next, image: 'file.png' },
    { ...next, image: 'data:image/png;base64,ZmFrZQ==' },
    { ...next, avatar: 'file.png' },
  ]) {
    expect((await save('identity', revisions.identity, value)).status).toBe(400);
  }
  const result = await save('identity', revisions.identity, next);
  expect(result.status).toBe(200);
  const updated = decode(await result.json());
  const url = updated.identity.avatarUrl;
  expect(url).toMatch(/^\/api\/agent\/avatar/);
  const image = await request(url);
  expect(image.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await image.arrayBuffer()).toString('base64')).toBe(png);
  const page = await (await request('/chat')).text();
  expect(page).toContain('Mira');
  expect(page).toContain('/api/agent/avatar');
  const revision = updated.revisions.identity;
  expect((await save('identity', revision, { name: 'Vega' })).status).toBe(200);
  expect((await settings()).identity.avatarUrl).toBeTruthy();
});

test('a Model save checks the fresh list using the chosen provider, without generating a reply', async () => {
  const before = await settings();
  const first = requests.length;
  const listing = await request('/api/agent/models?provider=Gateway');
  expect(await listing.json()).toEqual({ models: ['m1'] });
  const value = { provider: 'Gateway', model: 'm1' };
  const revision = before.revisions.model;
  for (const unavailable of ['{"data":[]}', 'bad response', '{"data":[{}]}']) {
    catalog = unavailable;
    const rejected = await save('model', revision, value);
    expect(rejected.status).toBe(400);
    const text = await rejected.text();
    expect(text).toContain(before.model.model);
    expect(text).not.toContain('fake-test-key');
    expect((await settings()).model).toEqual(before.model);
  }
  catalog = JSON.stringify({ data: [{ id: 'm1' }] });
  const result = await save('model', revision, value);
  expect(result.status).toBe(200);
  const text = await result.text();
  expect(text).not.toMatch(/fake-test-key|ODIN_SETTINGS_TEST_KEY|127\.0\.0\.1/);
  expect(decode(JSON.parse(text)).model).toMatchObject({ ...value, checkedAt: expect.any(String) });
  expect(requests.slice(first)).toEqual(
    Array.from({ length: 5 }, () => ({
      method: 'GET',
      url: '/v1/models',
      body: '',
      auth: 'Bearer fake-test-key',
    })),
  );
});

async function leaveInterrupted(runId: string) {
  await app.close();
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        {
          _tag: 'ReceiveInput',
          threadId: 'original',
          inputId: runId + '-input',
          principal: { kind: 'owner' },
          input: { kind: 'chat', text: 'Continue' },
        },
        {
          _tag: 'StartRun',
          threadId: 'original',
          runId,
          inputId: runId + '-input',
          inForce: {
            sections: { identity: 'e1', instructions: 'e2', model: 'e3', phrases: 'e4' },
            model: { provider: 'Default', model: 'test-model' },
            serverVersion: '0.0.0',
          },
        },
      ]);
      yield* store.rebuildProjections;
    }).pipe(Effect.provide(threadStoreLayer({ file: join(directory, 'odin.db') }))),
  );
}

test('a renamed Agent answers the original Thread with saved settings and recovers even if its provider goes away', async () => {
  const { revisions } = await settings();
  expect((await save('model', revisions.model, { provider: 'Gateway', model: 'm1' })).status).toBe(
    200,
  );
  expect((await save('instructions', revisions.instructions, 'Use lists.')).status).toBe(200);
  const response = await request('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      runId: 'prior',
      threadId: 'original',
      messages: [{ id: 'message', role: 'user', content: 'Hello' }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('RUN_FINISHED');
  expect(requests.at(-1)?.body).toContain('Use lists.');
  expect(requests.at(-1)?.body).toContain('"model":"m1"');
  expect((await save('identity', revisions.identity, { name: 'Nova' })).status).toBe(200);
  const decodeList = Schema.decodeUnknownSync(
    Schema.Struct({
      threads: Schema.Array(
        Schema.Struct({
          threadId: Schema.String,
          latest: Schema.Struct({
            status: Schema.String,
            text: Schema.String,
            reason: Schema.optional(Schema.String),
          }),
        }),
      ),
    }),
  );
  const list = async () =>
    decodeList(await (await request('/api/threads?threadId=original')).json());
  expect(await list()).toMatchObject({ threads: [{ threadId: 'original' }] });
  await leaveInterrupted('cut');
  await start('Other');
  await expect.poll(list, { timeout: 7000 }).toMatchObject({
    threads: [{ threadId: 'original', latest: { status: 'completed', text: 'Continue' } }],
  });
  expect(requests.at(-1)?.body).toContain('Use lists.');
  expect(requests.at(-1)?.body).toContain('Continue');
  await leaveInterrupted('cut-again');
  const previous = requests.length;
  await start('Other', false);
  const recovered = await settings();
  expect(recovered.identity.name).toBe('Nova');
  expect(recovered.providers).toEqual(['Default']);
  expect(recovered.model.provider).toBe('Gateway');
  expect(await list()).toMatchObject({
    threads: [
      {
        threadId: 'original',
        latest: { status: 'failed', reason: expect.stringContaining('Gateway') },
      },
    ],
  });
  expect(requests).toHaveLength(previous);
}, 30_000);

test('a delayed model check cannot overwrite another save and an already stale edit needs no check', async () => {
  const before = await settings();
  const gate = new EventEmitter();
  const entered = once(gate, 'entered');
  delayList = async () => {
    gate.emit('entered');
    await once(gate, 'release');
  };
  const edit = () => save('model', before.revisions.model, { provider: 'Gateway', model: 'm1' });
  const delayed = edit();
  try {
    await entered;
    expect((await edit()).status).toBe(200);
  } finally {
    gate.emit('release');
  }
  expect((await delayed).status).toBe(409);
  const count = requests.length;
  catalog = 'unavailable';
  expect((await edit()).status).toBe(409);
  expect(requests).toHaveLength(count);
});

test('a removed saved provider blocks a new Run and preserves the saved model', async () => {
  const { revisions } = await settings();
  expect((await save('model', revisions.model, { provider: 'Gateway', model: 'm1' })).status).toBe(
    200,
  );
  await app.close();
  await start('Odin', false);
  expect((await settings()).model).toMatchObject({ provider: 'Gateway', model: 'm1' });
  const response = await request('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      runId: 'new-run',
      threadId: 'thread',
      messages: [{ id: 'message', role: 'user', content: 'Hello' }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  expect(response.status).toBe(500);
  const body = await response.text();
  expect(body).toContain('The saved provider Gateway is unavailable.');
});

test('Identity is independent of theme preferences', async () => {
  const response = await request('/api/agent/settings');
  expect(await response.json()).toMatchObject({ identity: { name: 'Odin' } });
  const { revisions } = await settings();
  expect(
    (await save('identity', revisions.identity, { name: 'Odin', color: '#3B32C4' })).status,
  ).toBe(400);
});
