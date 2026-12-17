import { Effect, Schema } from 'effect';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { hindsightTools } from '../src/memory/hindsight.ts';
import { call } from './fixtures/history.ts';

const root = 'https://memory.example.test/api/';
const settings = { provider: 'hindsight', baseURL: root, bank: 'agent-bank' } as const;
const run = (tool: string, args: unknown) =>
  Effect.runPromise(call(hindsightTools(settings, 'example-key'), tool, args, Schema.Unknown));
afterEach(() => {
  vi.unstubAllGlobals();
});

test('Hindsight confirms a synchronous save in the configured bank and sends only selected text', async () => {
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ success: true, bank_id: settings.bank, items_count: 1, async: false }),
  );
  vi.stubGlobal('fetch', post);
  expect(await run('hindsight_retain', { text: 'Prefer a morning train.', bank: 'other' })).toEqual(
    { saved: true },
  );
  expect(post).toHaveBeenCalledTimes(1);
  const [url, init] = post.mock.calls[0];
  expect(String(url)).toBe(root + 'v1/default/banks/agent-bank/memories');
  expect(init.method).toBe('POST');
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer example-key');
  expect(init.redirect).toBe('error');
  expect(JSON.parse(String(init.body))).toEqual({
    items: [{ content: 'Prefer a morning train.' }],
    async: false,
  });
});

test('recall returns relevant facts and reflect returns a synthesis without service metadata', async () => {
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ results: [{ text: 'Travel by train.', tags: ['metadata'] }] }),
  );
  vi.stubGlobal('fetch', post);
  expect(await run('hindsight_recall', { query: 'How should I travel?' })).toEqual({
    memories: ['Travel by train.'],
  });
  post.mockResolvedValueOnce(Response.json({ text: 'Take the train.', trace: 'internal' }));
  expect(await run('hindsight_reflect', { query: 'Plan my trip.' })).toEqual({
    text: 'Take the train.',
  });
  expect(post.mock.calls.map(([url]) => String(url))).toEqual(
    ['memories/recall', 'reflect'].map((path) => root + 'v1/default/banks/agent-bank/' + path),
  );
  expect(
    post.mock.calls.map(
      ([, init]) =>
        Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ query: Schema.String })))(
          String(init.body),
        ).query,
    ),
  ).toEqual(['How should I travel?', 'Plan my trip.']);
});

test('failed requests do not leak service details or retry unconfirmed saves', async () => {
  const post = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ success: true, bank_id: 'other', items_count: 1, async: false }),
    )
    .mockResolvedValueOnce(
      Response.json({ success: true, bank_id: settings.bank, items_count: 1, async: true }),
    )
    .mockRejectedValueOnce(new Error('private detail'))
    .mockResolvedValueOnce(new Response('private detail', { status: 500 }))
    .mockResolvedValueOnce(Response.json({ results: [{ text: 123 }] }));
  vi.stubGlobal('fetch', post);
  for (let i = 0; i < 3; i++) {
    await expect(run('hindsight_retain', { text: 'Fact' })).rejects.toThrow(
      /^Hindsight save unconfirmed\. Check memory before retrying\.$/,
    );
  }
  for (const tool of ['hindsight_reflect', 'hindsight_recall']) {
    await expect(run(tool, { query: 'Search' })).rejects.toThrow(
      /^Cannot read Hindsight memory\. Check the provider and try again\.$/,
    );
  }
  expect(post).toHaveBeenCalledTimes(5);
});
