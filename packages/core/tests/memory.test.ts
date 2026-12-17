import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, Schema } from 'effect';
import { beforeEach, expect, test, vi } from 'vite-plus/test';
import { agentBriefs } from '../src/memory/briefs.ts';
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

test('a new Run loads the subject index and reads the profile and details only on demand', async () => {
  expect(await save({ ...brief, profile: 'I prefer concise reports.' })).toMatchObject({
    saved: true,
    profileSaved: true,
  });
  const reopened = notes();
  const context = await Effect.runPromise(reopened.recall);
  expect(context).not.toContain('I prefer concise reports.');
  expect(
    await Effect.runPromise(call(reopened.tools, 'read_memory_profile', {}, Schema.Unknown)),
  ).toEqual({ profile: 'I prefer concise reports.' });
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
  expect(configuredMemory({ ...config, memory: { model } }).settings).toEqual({
    provider: 'markdown',
    model,
  });
});

test('a corrected brief survives restart, rejects competing edits and stays with its Agent', async () => {
  const read = (who = 'Odin') =>
    Effect.runPromise(
      call(
        agentBriefs(file, who).tools,
        'read_brief',
        { brief: 'user' },
        Schema.Struct({ text: Schema.String, revision: Schema.String }),
      ),
    );
  const edit = (revision: string, text: string) =>
    Effect.runPromise(
      call(
        agentBriefs(file, 'Odin').tools,
        'update_brief',
        { brief: 'user', revision, text },
        Schema.Unknown,
      ),
    );
  const empty = await read();
  expect(empty.text).toBe('');
  await edit(empty.revision, 'Sam lives in Rome.');
  const original = await read();
  const changes = await Promise.allSettled([
    edit(original.revision, 'Sam moved to Oslo.'),
    edit(original.revision, 'Sam moved to Paris.'),
  ]);
  expect(changes.filter((c) => c.status === 'fulfilled')).toHaveLength(1);
  await expect(edit(original.revision, 'Overwrite')).rejects.toThrow(/revision/);
  const current = await read();
  expect(current.text).toMatch(/Oslo|Paris/);
  expect(await Effect.runPromise(agentBriefs(file, 'Odin').recall)).toContain(current.text);
  expect(await read('Other')).toEqual(empty);
  await edit(current.revision, '');
  expect(await Effect.runPromise(agentBriefs(file, 'Odin').recall)).toBe('');
});

test('Hindsight requires a dedicated bank and plain API root and never accepts Markdown model settings', () => {
  const memory = {
    provider: 'hindsight',
    baseURL: 'https://example.test/api/',
    bank: 'chief_1',
    apiKeyEnv: 'BANK_KEY',
  };
  expect(configuredMemory({ agent, memory })).toEqual({ settings: memory });
  const invalid: Array<Record<string, Schema.Json>> = [
    { bank: '../other' },
    { bank: '' },
    { baseURL: 'https://user@example.test' },
    { baseURL: 'https://example.test?key=private' },
    { apiKeyEnv: 'bad-key' },
    { model: { provider: 'Default', model: 'small' } },
  ];
  for (const override of invalid) {
    const result = configuredMemory({ agent, memory: { ...memory, ...override } });
    expect(result.settings).toBeUndefined();
    expect(result.warning).toMatch(/memory/i);
    expect(result.warning).not.toContain('private');
  }
});

test('an unreadable owner brief warns without hiding standing decisions or exposing failed content', async () => {
  await save(brief);
  const root = file + '.memory';
  const home = join(root, readdirSync(root)[0]);
  mkdirSync(join(home, 'USER.md'));
  writeFileSync(join(home, 'MEMORY.md'), 'Use the project calendar.');
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const context = await Effect.runPromise(agentBriefs(file, 'Odin').recall);
    expect(context).toContain('Use the project calendar.');
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('user brief'), expect.any(String));
    await expect(
      Effect.runPromise(
        call(agentBriefs(file, 'Odin').tools, 'read_brief', { brief: 'user' }, Schema.Unknown),
      ),
    ).rejects.toThrow(/regular memory file/);
  } finally {
    warning.mockRestore();
  }
});
