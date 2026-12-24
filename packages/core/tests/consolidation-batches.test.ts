import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FetchWrapper } from '@tanstack/ai';
import { Effect, Schema } from 'effect';
import { SqlClient } from 'effect/sql';
import { SqliteClient } from '@effect/sql-sqlite-node';
import { beforeEach, expect, test, vi } from 'vite-plus/test';
import { markdownMemory } from '../src/memory/markdown.ts';
import { consolidate, profileChat, profileModel } from '../src/memory/consolidation.ts';
import type { ProfileModel } from '../src/memory/consolidation.ts';
import { bodyText } from '../src/model-answer.ts';
import { estimateTokens } from '../src/model-window.ts';
import { ThreadStore, threadStoreLayer } from '../src/thread-store/store.ts';
import { call } from './fixtures/history.ts';
import { scriptedCompletions } from './fixtures/chat-completions.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';

let file: string;
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'odin-batches-'));
  file = join(dir, 'odin.db');
  return () => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true });
  };
});
const memory = () => markdownMemory(file, 'Odin');
const profile = async () =>
  (
    await Effect.runPromise(
      call(memory().tools, 'read_memory_profile', {}, Schema.Struct({ profile: Schema.String })),
    )
  ).profile;
const save = (id: string, text: string) =>
  Effect.runPromise(
    call(memory().tools, 'save_memory', { id, when: 'For reports', text }, Schema.Unknown),
  );
/** Ten notes, far more than one small window holds. */
const ids = Array.from({ length: 10 }, (_, i) => 'note-' + i);
const textOf = (id: string) => (id + ' says "deadline"\n').repeat(200);
const saveMany = async () => {
  for (const id of ids) {
    await save(id, textOf(id));
  }
};

const Sent = Schema.Struct({
  profile: Schema.String,
  notes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      text: Schema.String,
      part: Schema.optionalKey(Schema.Number),
      last: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      messages: Schema.Array(Schema.Struct({ content: Schema.String })),
      response_format: Schema.Struct({ json_schema: Schema.Struct({ schema: Schema.Unknown }) }),
    }),
  ),
);
/** What a provider counts: it decodes the body before it reads the text. */
const inputTokens = (body: string) => {
  const { messages, response_format } = decodeBody(body);
  return [
    ...messages.map((message) => message.content),
    JSON.stringify(response_format.json_schema.schema),
  ].reduce((sum, text) => sum + estimateTokens(text), 0);
};
const sent = (body: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Sent))(decodeBody(body).messages.at(-1)?.content);

const drafts = (count: number): Array<ScriptedReply> =>
  Array.from({ length: count }, (_, i) => ({ text: `{"profile":"Draft ${i + 1}."}` }));

/** A model with a small window, whose provider refuses a request that would
 * not leave a quarter of the window free. */
function daily(
  window: number,
  replies: ReadonlyArray<ScriptedReply> = drafts(40),
  /** Runs while a Model call is open, before its answer arrives. */
  during?: (call: number) => Promise<void>,
) {
  const scripted = scriptedCompletions(replies);
  const requests: Array<string> = [];
  const state = { refused: 0 };
  const limit =
    (record: FetchWrapper): FetchWrapper =>
    (answer) =>
      record(async (input, init) => {
        const body = bodyText(init) ?? '';
        requests.push(body);
        if (inputTokens(body) > window * 0.75) {
          state.refused += 1;
          return Response.json({ error: { message: 'too large' } }, { status: 400 });
        }
        await during?.(requests.length);
        return answer(input, init);
      });
  const model: ProfileModel = {
    selection: { provider: 'Small', model: 'test-model' },
    window,
    chunks: (source, record) =>
      profileChat(scripted.adapter, source, scripted.wrapFetch(limit(record))),
  };
  const run = (day: string) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* consolidate({ memory: memory(), store, model, now: new Date(day + 'T17:00:00Z') });
        return {
          attempt: yield* store.consolidations.read('Odin', day),
          batches: yield* store.consolidations.batches('Odin', day),
        };
      }).pipe(Effect.provide(threadStoreLayer({ file }))),
    );
  return { run, requests, state };
}

test('covers every note across requests that all fit, carrying the draft forward and recording each batch', async () => {
  await saveMany();
  const { run, requests, state } = daily(6000);
  const { attempt, batches } = await run('2026-01-01');
  expect(state.refused).toBe(0);
  expect(requests.length).toBeGreaterThan(2);
  const notes = requests.flatMap((body) => sent(body).notes);
  expect(notes.map((note) => note.id)).toEqual(ids);
  expect(notes.map((note) => note.text)).toEqual(ids.map(textOf));
  expect(requests.map((body) => sent(body).profile)).toEqual(
    requests.map((_, i) => (i === 0 ? '' : `Draft ${i}.`)),
  );
  expect(await profile()).toBe(`Draft ${requests.length}.`);
  expect(attempt).toMatchObject({ outcome: 'finished', request: null, answer: null });
  expect(batches).toEqual(
    requests.map((request, i) => ({
      batch: i + 1,
      request,
      answer: `{"profile":"Draft ${i + 1}."}`,
      usage: expect.any(String),
      startedAt: expect.any(String),
      endedAt: expect.any(String),
      outcome: 'finished',
    })),
  );
  const count = requests.length;
  await run('2026-01-02');
  expect(requests.length).toBe(count);
});

test('sends what a note says and not its revision, which costs far more tokens than its length suggests', async () => {
  await save('travel', 'Trains.');
  const { run, requests } = daily(9000);
  await run('2026-01-01');
  expect(decodeBody(requests[0]).messages.at(-1)?.content).toBe(
    JSON.stringify({
      profile: '',
      notes: [{ id: 'travel', when: 'For reports', text: 'Trains.' }],
    }),
  );
});

test('a small model still consolidates a short note', async () => {
  await save('travel', 'Trains.');
  const { run, state } = daily(4096);
  expect((await run('2026-01-01')).attempt).toMatchObject({ outcome: 'finished' });
  expect(state.refused).toBe(0);
  expect(await profile()).toBe('Draft 1.');
});

test('counts the escapes in the notes once, as the model reads them', async () => {
  await save('quotes', '"'.repeat(3000));
  const { run, requests, state } = daily(3000);
  expect((await run('2026-01-01')).attempt).toMatchObject({ outcome: 'finished' });
  expect(state.refused).toBe(0);
  expect(requests).toHaveLength(1);
  expect(sent(requests[0] ?? '').notes).toEqual([{ id: 'quotes', text: '"'.repeat(3000) }]);
});

test('splits a note larger than a batch without losing text or breaking a surrogate pair', async () => {
  const long = 'a' + '😀'.repeat(5999);
  await save('long', long);
  await save('short', 'Kept whole.');
  const { run, requests, state } = daily(6000);
  expect((await run('2026-01-01')).attempt).toMatchObject({ outcome: 'finished' });
  expect(state.refused).toBe(0);
  const notes = requests.flatMap((body) => sent(body).notes);
  const pieces = notes.filter((note) => note.id === 'long');
  expect(pieces.length).toBeGreaterThan(1);
  expect(pieces.map((piece) => piece.part)).toEqual(pieces.map((_, i) => i + 1));
  expect(pieces.map((piece) => piece.last)).toEqual(pieces.map((_, i) => i === pieces.length - 1));
  expect(pieces.filter((piece) => /\p{Surrogate}/u.test(piece.text))).toEqual([]);
  expect(pieces.map((piece) => piece.text).join('')).toBe(long);
  expect(notes.at(-1)).toMatchObject({ id: 'short', text: 'Kept whole.' });
});

test('a failed middle batch keeps the last good profile, and a later day starts over', async () => {
  const logs = (['log', 'info', 'debug', 'warn', 'error', 'dir'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  await save('first', 'Original.');
  const replies = [
    ...drafts(1),
    ...drafts(1),
    { status: 400 },
    ...Array.from({ length: 20 }, () => ({ text: '{"profile":"Current."}' })),
  ];
  const { run, requests } = daily(9000, replies);
  await run('2026-01-01');
  await saveMany();
  const failed = await run('2026-01-02');
  expect(failed.attempt).toMatchObject({ outcome: 'failed' });
  expect(failed.batches.map((batch) => batch.outcome)).toEqual(['finished', 'failed']);
  expect(await profile()).toBe('Draft 1.');
  expect(requests.length).toBe(3);
  expect(JSON.stringify([failed, logs.map((log) => log.mock.calls)])).not.toContain(
    'refused the request',
  );
  await run('2026-01-02');
  expect(requests.length).toBe(3);
  expect((await run('2026-01-03')).attempt).toMatchObject({ outcome: 'finished' });
  const restarted = sent(requests[3]);
  expect(restarted.profile).toBe('Draft 1.');
  expect(restarted.notes[0]?.id).toBe('first');
  expect(await profile()).toBe('Current.');
});

test('stops and says why when no piece of a note fits beside the draft', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  await save('long', 'x'.repeat(12_000));
  const { run, requests } = daily(1500, [{ text: JSON.stringify({ profile: 'p'.repeat(4000) }) }]);
  const { attempt, batches } = await run('2026-01-01');
  expect(requests.length).toBe(1);
  expect(attempt).toMatchObject({ outcome: 'failed' });
  expect(batches.map((batch) => batch.outcome)).toEqual(['finished']);
  expect(await profile()).toBe('');
  expect(errors.mock.calls.join()).toContain('window');
});

test('takes the window from the configured compaction windows', () => {
  const selection = { provider: 'Small', model: 'test-model' };
  const config = {
    agent: {
      name: 'Odin',
      instructions: 'Help.',
      model: {
        provider: 'openai-compatible' as const,
        baseURL: 'https://models.example/v1',
        model: 'test-model',
        apiKeyEnv: 'TEST_MODEL_KEY',
      },
    },
    providers: [
      { name: 'Small', baseURL: 'https://models.example/v1', apiKeyEnv: 'TEST_MODEL_KEY' },
    ],
    compaction: { windows: [{ ...selection, tokens: 9000 }] },
  };
  expect(profileModel(config, selection, {}).window).toBe(9000);
});

test('opens a store from before batches with its records intact', async () => {
  await save('travel', 'Trains.');
  await Effect.runPromise(Effect.void.pipe(Effect.provide(threadStoreLayer({ file }))));
  const old = {
    request: '{"old":"request"}',
    answer: '{"profile":"Old."}',
    outcome: 'finished',
    provider: 'Small',
    model: 'test-model',
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TABLE memory_consolidation_batches`;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 21`;
      yield* sql`INSERT INTO memory_consolidations(agent,day,source,provider,model,started_at,request,answer,outcome)
        VALUES ('Odin','2025-12-31','digest',${old.provider},${old.model},'2025-12-31T17:00:00Z',${old.request},${old.answer},${old.outcome})`;
    }).pipe(Effect.provide(SqliteClient.layer({ filename: file }))),
  );
  const { run } = daily(128_000);
  const before = await run('2025-12-31');
  expect(before).toEqual({ attempt: old, batches: [] });
  const after = await run('2026-01-01');
  expect(after.attempt).toMatchObject({ outcome: 'finished' });
  expect(after.batches).toHaveLength(1);
});

test('a profile saved between batches is kept, and the next day starts over from it', async () => {
  await saveMany();
  const { run, requests } = daily(6000, drafts(40), async (request) => {
    if (request === 2) {
      await Effect.runPromise(
        call(
          memory().tools,
          'save_memory',
          { id: 'saved', when: 'For reports', text: 'Saved.', profile: 'Saved by the Agent.' },
          Schema.Unknown,
        ),
      );
    }
  });
  const { attempt, batches } = await run('2026-01-01');
  expect(batches.length).toBeGreaterThan(2);
  expect(attempt).toMatchObject({ outcome: 'failed' });
  expect(await profile()).toBe('Saved by the Agent.');
  const first = requests.length;
  expect((await run('2026-01-02')).attempt).toMatchObject({ outcome: 'finished' });
  expect(sent(requests[first] ?? '').profile).toBe('Saved by the Agent.');
  expect(await profile()).toBe(`Draft ${requests.length}.`);
});
