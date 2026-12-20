import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSchedule, defaultPolicy, threadStoreLayer } from '@odin/core';
import { Effect, Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { PolicyView, VerdictsView } from '../src/policy-api.ts';
import {
  at,
  countingTool,
  setTime,
  testScheduler,
} from '../../../packages/core/tests/fixtures/scheduler.ts';
import { judgeAnswer, standInJudge } from '../../../packages/core/tests/fixtures/stand-in-judge.ts';

// The Policy page's endpoints (docs/thread-store.md, "Editing the Policy"),
// against a store set up from a file with an unreadable rule and a local
// stand-in Connection.

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const standIn = fileURLToPath(
  new URL('../../../packages/core/tests/fixtures/schedule-stand-in.ts', import.meta.url),
);
let app: ViteDevServer;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-policy-routes-'));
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
          tools: { disk_usage: 'read', list_saved: 'consequential', article_titles: 'read' },
        },
      ],
      policy: {
        rules: [
          { tool: 'delete_thread', outcome: 'ask' },
          { principal: 'schedule', toolClass: 'consequential', outcome: 'deny' },
          { toolClass: 'destructive', outcome: 'deny' },
        ],
      },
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

const decodeView = Schema.decodeUnknownSync(PolicyView);
const read = async () => decodeView(await (await fetch(appUrl('/api/policy'))).json());
const save = (body: unknown) =>
  fetch(appUrl('/api/policy'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

test('the table set up from the file reads with its unreadable rule, the defaults, the tools and the Schedules', async () => {
  const view = await read();
  expect(view.source).toBe('file');
  expect(view.revision).toMatch(/^[0-9a-f]{64}$/);
  expect(view.rules).toEqual([
    { rule: 1, tool: 'delete_thread', outcome: 'ask' },
    { rule: 2, principal: 'schedule', toolClass: 'consequential', outcome: 'deny' },
    {
      rule: 3,
      problem:
        'names the Tool class "destructive", which is not read, reversible-scoped or consequential',
      written: '{"toolClass":"destructive","outcome":"deny"}',
    },
  ]);
  expect(view.defaults[0]).toEqual({
    row: 'owner-read',
    principal: 'owner',
    toolClass: 'read',
    outcome: 'allow',
  });
  expect(view.defaults.at(-1)).toEqual({ row: 'any-other', outcome: 'ask' });
  expect(view.tools).toContainEqual({ name: 'rename_thread', toolClass: 'reversible-scoped' });
  expect(view.tools).toContainEqual({
    name: 'lab_list_saved',
    toolClass: 'consequential',
    connection: 'lab',
  });
  expect(view.schedules).toEqual([]);
});

test('a save replaces the rules, and a save from the older revision is refused with 409', async () => {
  const before = await read();
  const rules = [
    { principal: 'owner', tool: 'lab_list_saved', workspace: 'lab', outcome: 'allow' },
    { principal: { schedule: 'disk' }, toolClass: 'consequential', outcome: 'deny' },
  ];
  const saved = await save({ revision: before.revision, rules });
  expect(saved.status).toBe(200);
  const view = decodeView(await saved.json());
  expect(view.source).toBe('owner');
  expect(view.revision).not.toBe(before.revision);
  expect(view.rules).toEqual(rules.map((rule, index) => ({ rule: index + 1, ...rule })));
  expect(await read()).toEqual(view);

  const stale = await save({ revision: before.revision, rules: [] });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual({
    error:
      'The Policy changed since this page loaded it, so nothing was saved. Reload the Policy to see the latest rules.',
  });
  expect((await read()).revision).toBe(view.revision);
});

test('a rule the server cannot read is refused with 400, naming its place, and nothing is saved', async () => {
  const before = await read();
  const refused = await save({
    revision: before.revision,
    rules: [
      { tool: 'delete_thread', outcome: 'ask' },
      { tool: 'delete_thread', toolClass: 'read', outcome: 'allow' },
    ],
  });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({
    error:
      'Rule 2 cannot be read: it names both a tool and a Tool class: a rule names one of them, or neither for any tool. Nothing was saved.',
    rule: 2,
  });
  expect(await read()).toEqual(before);
  const malformed = await save({ rules: 'none' });
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toEqual({
    error: 'Send the revision you loaded and the list of rules.',
  });
});

test('the Policy names the hosted Agent’s Schedules, and the verdicts list starts empty', async () => {
  const created = await fetch(appUrl('/api/schedules'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'create',
      destination: { kind: 'dedicated' },
      draft: {
        name: 'Disk check',
        instructions: 'Check the disks.',
        rule: { kind: 'interval', minutes: 60, from: '2027-01-04T06:00:00.000Z' },
        work: { kind: 'agent' },
        reporting: 'every-result',
        maxActive: 1,
        missed: 'latest',
        access: { tools: [], history: false, memory: false, ownExecutions: false },
        approval: null,
      },
    }),
  });
  expect(created.status).toBe(200);
  const { schedules } = await read();
  expect(schedules).toEqual([{ id: expect.any(String), name: 'Disk check' }]);
  const verdicts = await fetch(appUrl('/api/policy/verdicts'));
  expect(verdicts.status).toBe(200);
  expect(Schema.decodeUnknownSync(VerdictsView)(await verdicts.json())).toEqual({ verdicts: [] });
});

test('a verdict from a Schedule’s execution keeps the Schedule’s name after the Schedule is deleted', async () => {
  const { tool } = countingTool('fleet_tag', 'reversible-scoped');
  const { judge } = standInJudge([judgeAnswer('run', 'Apply the tag.')]);
  const { scheduler } = testScheduler({
    tools: [tool],
    judge,
    policy: defaultPolicy,
    replies: [{ toolCalls: [{ id: 'p1', name: tool.name, arguments: '{}' }] }, { text: 'Tagged.' }],
  });
  await Effect.runPromise(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* createSchedule({
          scheduleId: 'morning-brief',
          agentName: 'Odin',
          definition: {
            name: 'Morning brief',
            instructions: 'Tag the hosts.',
            rule: { kind: 'calendar', timeZone: 'UTC', at: ['06:00'], on: { kind: 'daily' } },
            work: { kind: 'agent' },
            reporting: 'every-result',
            maxActive: 1,
            missed: 'latest',
            access: { tools: [tool.name], history: false, memory: false, ownExecutions: false },
            destination: { kind: 'dedicated', threadId: 'morning-brief-thread' },
          },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        yield* scheduler.tick('Odin');
      }),
    ).pipe(Effect.provide(threadStoreLayer({ file: join(directory, 'odin.db') }))),
  );
  const decodeVerdicts = Schema.decodeUnknownSync(VerdictsView);
  const latest = async () =>
    decodeVerdicts(await (await fetch(appUrl('/api/policy/verdicts'))).json()).verdicts[0];
  expect(await latest()).toMatchObject({
    scheduleId: 'morning-brief',
    scheduleName: 'Morning brief',
  });
  const deleted = await fetch(appUrl('/api/schedules'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'delete', scheduleId: 'morning-brief' }),
  });
  expect(deleted.status).toBe(200);
  expect(await latest()).toMatchObject({
    scheduleId: 'morning-brief',
    scheduleName: 'Morning brief',
  });
});
