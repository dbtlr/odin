import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { SchedulesView } from '../src/schedule-api.ts';
import { runWindow } from '../src/server/schedule-routes.ts';
import type { ScheduleDraft } from '../src/schedule-api.ts';

// The owner's Schedules over HTTP (docs/thread-store.md, "Managing
// Schedules"), against a local stand-in Connection with a versioned tool.

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const standIn = fileURLToPath(
  new URL('../../../packages/core/tests/fixtures/schedule-stand-in.ts', import.meta.url),
);
let app: ViteDevServer;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-schedule-routes-'));
  const configFile = join(directory, 'odin.config.json');
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model: {
          provider: 'openai-compatible',
          baseURL: 'http://127.0.0.1:9/v1',
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
        connections: ['lab'],
      },
      store: { file: join(directory, 'odin.db') },
      connections: [
        {
          name: 'lab',
          stdio: { command: 'node', args: [standIn], env: ['PATH'] },
          tools: { disk_usage: 'read', list_saved: 'read', article_titles: 'read' },
        },
      ],
    }),
  );
  process.env['ODIN_CONFIG'] = configFile;
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
});

afterAll(async () => {
  await app.close();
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

const decodeView = Schema.decodeUnknownSync(SchedulesView);
const decodeError = Schema.decodeUnknownSync(Schema.Struct({ error: Schema.String }));
const decodeThreads = Schema.decodeUnknownSync(
  Schema.Struct({
    topics: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, members: Schema.Number }),
    ),
    threads: Schema.Array(Schema.Unknown),
  }),
);
const errorOf = async (response: Response) => decodeError(await response.json()).error;
const read = async (query = '') =>
  decodeView(await (await fetch(appUrl(`/api/schedules${query}`))).json());
const change = (body: unknown) =>
  fetch(appUrl('/api/schedules'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

// The owner's Threads and Topics, as the chat page reads and files them.
const file = (body: unknown) =>
  fetch(appUrl('/api/threads'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const threads = async () =>
  decodeThreads(await (await fetch(appUrl('/api/threads?threadId='))).json());

const disk: ScheduleDraft = {
  name: 'Disk check',
  instructions: '',
  rule: { kind: 'interval', minutes: 60, from: '2027-01-04T06:00:00.000Z' },
  work: {
    kind: 'action',
    action: { tool: 'lab_disk_usage', arguments: { volume: 'cache', threshold: 80 } },
    report: 'direct',
  },
  reporting: 'findings-and-failures',
  maxActive: 1,
  missed: 'latest',
  access: { tools: [], history: false, memory: false, ownExecutions: false },
  approval: { version: '3' },
};

test('a fresh server lists no Schedules and the Connection tools a Schedule may use', async () => {
  const view = await read();
  expect(view.schedules).toEqual([]);
  expect(view.catalog).toEqual([
    { name: 'lab_disk_usage', title: 'Check disk usage', version: '3', connection: 'lab' },
    { name: 'lab_list_saved', title: 'List saved articles', connection: 'lab' },
    { name: 'lab_article_titles', title: 'Read article titles', connection: 'lab' },
  ]);
});

test('the owner creates, edits, pauses, resumes and deletes a Schedule, one record throughout', async () => {
  const created = await change({
    action: 'create',
    draft: disk,
    destination: { kind: 'dedicated' },
  });
  expect(created.status).toBe(200);
  const listed = await read();
  expect(listed.schedules).toHaveLength(1);
  const schedule = listed.schedules[0];
  expect(schedule).toMatchObject({
    status: 'active',
    approval: {
      tool: 'lab_disk_usage',
      arguments: { volume: 'cache', threshold: 80 },
      version: '3',
    },
    definition: { maxActive: 1, missed: 'latest', reporting: 'findings-and-failures' },
  });

  const edited = await change({
    action: 'edit',
    scheduleId: schedule.id,
    revision: schedule.revision,
    destination: schedule.definition.destination,
    draft: { ...disk, maxActive: 3, missed: 'replay' },
  });
  expect(edited.status).toBe(200);
  const stale = await change({
    action: 'edit',
    scheduleId: schedule.id,
    revision: schedule.revision,
    destination: schedule.definition.destination,
    draft: { ...disk, maxActive: 2 },
  });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual({
    error: 'This Schedule changed. Reopen it and edit it again.',
  });
  const after = (await read()).schedules[0];
  expect(after.definition).toMatchObject({ maxActive: 3, missed: 'replay' });
  expect(after.approval).toEqual(schedule.approval);

  expect((await change({ action: 'pause', scheduleId: schedule.id })).status).toBe(200);
  expect((await read()).schedules[0]).toMatchObject({ status: 'paused', nextFiring: null });
  expect((await change({ action: 'resume', scheduleId: schedule.id })).status).toBe(200);
  expect((await read()).schedules[0]?.status).toBe('active');
  expect((await change({ action: 'delete', scheduleId: schedule.id })).status).toBe(200);
  expect((await read()).schedules).toEqual([]);
  const gone = await change({ action: 'pause', scheduleId: schedule.id });
  expect(gone.status).toBe(409);
});

test('a Topic counts a new Schedule’s own Thread, which the list leaves out until something happens in it', async () => {
  expect((await file({ action: 'create', name: 'Fleet' })).status).toBe(200);
  const [topic] = (await threads()).topics;
  expect(topic).toMatchObject({ name: 'Fleet', members: 0 });
  const created = await change({
    action: 'create',
    draft: disk,
    destination: { kind: 'dedicated' },
  });
  expect(created.status).toBe(200);
  const threadId = (await read()).schedules[0].definition.destination;
  const moved = await file({ action: 'move', threadId, from: null, topicId: topic.id });
  expect(moved.status).toBe(200);

  expect(await threads()).toMatchObject({ topics: [{ name: 'Fleet', members: 1 }], threads: [] });

  await change({ action: 'delete', scheduleId: (await read()).schedules[0].id });
});

test('advance approval needs a versioned tool and the version the owner saw', async () => {
  const unversioned = await change({
    action: 'create',
    draft: {
      ...disk,
      work: { ...disk.work, action: { tool: 'lab_list_saved', arguments: {} } },
    },
    destination: { kind: 'dedicated' },
  });
  expect(unversioned.status).toBe(409);
  expect(await unversioned.json()).toEqual({
    error:
      'lab_list_saved enforces no version, so it can’t be approved in advance. It stays under your ordinary Policy.',
  });
  const changedVersion = await change({
    action: 'create',
    draft: { ...disk, approval: { version: '2' } },
    destination: { kind: 'dedicated' },
  });
  expect(changedVersion.status).toBe(409);
  expect(await errorOf(changedVersion)).toBe(
    'lab_disk_usage now enforces version 3. Review the action and approve it again.',
  );
  expect((await read()).schedules).toEqual([]);
});

test('a refused draft explains itself and saves nothing', async () => {
  const refused = await change({
    action: 'create',
    draft: { ...disk, rule: { kind: 'cron', expression: '61 * * * *', timeZone: 'Europe/Berlin' } },
    destination: { kind: 'dedicated' },
  });
  expect(refused.status).toBe(409);
  expect(await errorOf(refused)).toMatch(/minute/i);
  expect((await read()).schedules).toEqual([]);
  expect((await change({ action: 'nothing' })).status).toBe(400);
});

test('a Schedule’s runs are listed a page of 40 at a time, as far back as the owner loads', async () => {
  expect([null, '', '0', '-80', '12.5', 'all', '40'].map(runWindow)).toEqual([
    40, 40, 40, 40, 40, 40, 40,
  ]);
  expect(['80', '81', '120', '2000', '2040'].map(runWindow)).toEqual([80, 120, 120, 2000, 2040]);
  const view = await read('?scheduleId=none&runs=80');
  expect(view.executions).toEqual([]);
  expect(view.moreRuns).toBe(false);
});
