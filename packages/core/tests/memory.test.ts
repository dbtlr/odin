import { mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, Schema } from 'effect';
import { beforeEach, expect, test } from 'vite-plus/test';
import { markdownMemory } from '../src/memory/markdown.ts';
import { configuredMemory } from '../src/memory/config.ts';
import { agent } from './fixtures.ts';
import { call } from './fixtures/history.ts';

let file: string;
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'odin-memory-'));
  file = join(dir, 'odin.db');
  return () => rmSync(dir, { recursive: true });
});

const notes = (agent = 'Odin') => markdownMemory(file, agent);
const brief = { id: 'brief', when: 'Preparing a morning brief', text: 'Include open deadlines.' };
const save = (args: unknown) =>
  Effect.runPromise(call(notes().tools, 'save_memory', args, Schema.Unknown));

test('a new Run loads a profile and subject, with the full note available only on demand to its Agent', async () => {
  expect(await save({ ...brief, profile: 'I prefer concise reports.' })).toMatchObject({
    saved: true,
    profileSaved: true,
  });
  const reopened = notes();
  const context = await Effect.runPromise(reopened.recall);
  expect(context).toContain('I prefer concise reports.');
  expect(context).toContain(brief.when);
  expect(context).not.toContain(brief.text);
  const read = (agent: string) =>
    Effect.runPromise(call(notes(agent).tools, 'read_memory', { id: 'brief' }, Schema.Unknown));
  expect(await read('Odin')).toMatchObject(brief);
  expect(await Effect.runPromise(notes('Other').recall)).not.toContain(brief.when);
  await expect(read('Other')).rejects.toThrow(/not found/);
});

test('only one of two simultaneous edits from the same revision can replace the note and index entry', async () => {
  await save(brief);
  await expect(save({ ...brief, text: 'new' })).rejects.toThrow(/revision/);
  const { revision } = await Effect.runPromise(
    call(
      notes().tools,
      'read_memory',
      { id: brief.id },
      Schema.Struct({ revision: Schema.String }),
    ),
  );
  const edit = { ...brief, revision, when: 'Before breakfast' };
  const results = await Promise.allSettled([save(edit), save({ ...edit, text: 'another' })]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const context = await Effect.runPromise(notes().recall);
  expect(context).toContain(edit.when);
  expect(context).not.toContain(brief.when);
});

// Separate the dates explicitly even on filesystems with coarse timestamp resolution.
async function fillIndex(position: 'oldest' | 'newest') {
  const others = Array.from({ length: 64 }, (_, n) => ({
    // Make filename ordering disagree with recency in both cases.
    id: (position === 'oldest' ? 'z' : 'a') + n,
    when: 'Check lists',
    text: 'other',
  }));
  const ordered = position === 'oldest' ? [brief, ...others] : [...others, brief];
  const root = file + '.memory';
  for (const note of ordered) {
    await save(note);
  }
  const directory = join(root, readdirSync(root)[0], 'notes');
  for (const [index, note] of ordered.entries()) {
    const time = new Date(Date.UTC(2026, 0, 1, 0, index));
    utimesSync(join(directory, note.id + '.md'), time, time);
  }
}

test('word search finds a body outside the compact index, without passing all notes into the Run', async () => {
  await fillIndex('oldest');
  expect(await Effect.runPromise(notes().recall)).not.toContain(brief.when);
  const results = await Effect.runPromise(
    call(notes().tools, 'search_memory', { query: 'DEADLINES' }, Schema.Unknown),
  );
  expect(results).toEqual({ matches: [{ id: brief.id, when: brief.when }] });
});

test('a new note appears immediately even when the compact index is full', async () => {
  await fillIndex('newest');
  expect(await Effect.runPromise(notes().recall)).toContain(brief.when);
});

test('old configurations enable Markdown, false turns it off and a bad selection warns without redirecting notes', () => {
  const config = { agent };
  expect(configuredMemory(config)).toEqual({ settings: { provider: 'markdown' } });
  expect(configuredMemory({ ...config, memory: false })).toEqual({});
  const invalid: Array<Schema.Json> = [
    { provider: 'other' },
    { modle: {} },
    { model: { provider: 'missing', model: 'small' } },
    null,
  ];
  for (const memory of invalid) {
    const result = configuredMemory({ ...config, memory });
    expect(result.settings).toBeUndefined();
    expect(result.warning).toMatch(/memory/i);
  }
  const model = { provider: 'Default', model: 'small' };
  expect(configuredMemory({ ...config, memory: { model } }).settings?.model).toEqual(model);
});
