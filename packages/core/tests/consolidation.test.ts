import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, Schema } from 'effect';
import { beforeEach, expect, test } from 'vite-plus/test';
import { markdownMemory } from '../src/memory/markdown.ts';
import { consolidate, profileChat } from '../src/memory/consolidation.ts';
import type { ProfileModel } from '../src/memory/consolidation.ts';
import { ThreadStore, threadStoreLayer } from '../src/thread-store/store.ts';
import { call } from './fixtures/history.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';
import { scriptedCompletions } from './fixtures/chat-completions.ts';

let file: string;
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'odin-consolidation-'));
  file = join(dir, 'odin.db');
  return () => rmSync(dir, { recursive: true });
});
const memory = () => markdownMemory(file, 'Odin');
const profile = async () =>
  (
    await Effect.runPromise(
      call(memory().tools, 'read_memory_profile', {}, Schema.Struct({ profile: Schema.String })),
    )
  ).profile;
function daily(answers: Array<string | ScriptedReply>) {
  const scripted = scriptedCompletions(
    answers.map((answer) => (typeof answer === 'string' ? { text: answer } : answer)),
  );
  const model: ProfileModel = {
    selection: { provider: 'Small', model: 'test-model' },
    window: 128_000,
    chunks: (source, record) => profileChat(scripted.adapter, source, scripted.wrapFetch(record)),
  };
  const run = (day: string) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* consolidate({ memory: memory(), store, model, now: new Date(day + 'T17:00:00Z') });
        const attempt = yield* store.consolidations.read('Odin', day);
        const [batch, ...rest] = yield* store.consolidations.batches('Odin', day);
        // Everything here fits one window.
        expect(rest).toEqual([]);
        return attempt && { ...attempt, request: batch?.request, answer: batch?.answer };
      }).pipe(Effect.provide(threadStoreLayer({ file }))),
    );
  return { run, state: scripted.state };
}
const save = (id: string) =>
  Effect.runPromise(
    call(
      memory().tools,
      'save_memory',
      { id, when: 'For reports', text: 'Include deadlines for ' + id },
      Schema.Unknown,
    ),
  );

test('one recorded call per changed UTC day, across restarts, without a Run or a loop caused by writing the profile', async () => {
  const { run, state } = daily([
    '{"profile":"Track deadlines."}',
    '{"profile":"Track two subjects."}',
  ]);
  await run('2026-01-01');
  expect(state.requests).toBe(0);
  await save('travel');
  const record = await run('2026-01-01');
  expect(record).toMatchObject({
    provider: 'Small',
    model: 'test-model',
    answer: '{"profile":"Track deadlines."}',
    outcome: 'finished',
  });
  expect(record?.request).toContain('Include deadlines for travel');
  expect(record?.request).not.toContain('Bearer');
  expect(await profile()).toContain('Track deadlines.');
  await run('2026-01-02');
  expect(state.requests).toBe(1);
  await save('food');
  await run('2026-01-02');
  await save('weather');
  await run('2026-01-02');
  expect(state.requests).toBe(2);
  expect(await profile()).toContain('Track two subjects.');
});

test('an invalid summary keeps the last good profile and leaves the same notes eligible tomorrow', async () => {
  await save('travel');
  const { run, state } = daily([
    '{"profile":"Keep this."}',
    '{"profile":"  "}',
    '{"profile":"Now current."}',
  ]);
  await run('2026-01-03');
  await save('brief');
  expect(await run('2026-01-04')).toMatchObject({ outcome: 'failed', answer: '{"profile":"  "}' });
  expect(await profile()).toContain('Keep this.');
  await run('2026-01-04');
  expect(state.requests).toBe(2);
  expect(await run('2026-01-05')).toMatchObject({ outcome: 'finished' });
  expect(await profile()).toContain('Now current.');
});

test.each(['content_filter', 'length'] as const)(
  'a %s response cannot replace a good profile even with valid JSON',
  async (finishReason) => {
    const text = '{"profile":"Incomplete."}';
    const { run } = daily([
      '{"profile":"Original."}',
      { text, finishReason },
      '{"profile":"Updated."}',
    ]);
    await save('travel');
    await run('2026-01-01');
    await save('brief');
    expect(await run('2026-01-02')).toMatchObject({ outcome: 'failed', answer: text });
    expect(await profile()).toContain('Original.');
    expect(await run('2026-01-03')).toMatchObject({ outcome: 'finished' });
    expect(await profile()).toContain('Updated.');
  },
);
