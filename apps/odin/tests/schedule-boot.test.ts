import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ThreadStore, threadStoreLayer } from '@odin/core';
import type { ScheduleDefinition } from '@odin/core';
import { Effect, Option } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

// The scheduler runs inside the Odin server from the moment its store opens,
// with no browser attached. Two Schedules whose firings fell due
// while the server was down run at boot through a real stdio Connection: one
// reports directly, one waits for the owner's Approval over HTTP.

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const stdioServer = fileURLToPath(
  new URL('../../../packages/core/tests/fixtures/mcp-stdio-server.ts', import.meta.url),
);
let app: ViteDevServer;
let directory: string;
let storeFile: string;

const model = {
  provider: 'openai-compatible',
  baseURL: 'http://127.0.0.1:9/v1',
  model: 'test-model',
  apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
} as const;

/** A check every minute since ten minutes before boot, reporting `tool` directly to its own Thread. */
function everyMinute(name: string, tool: string): ScheduleDefinition {
  return {
    name,
    instructions: '',
    rule: { kind: 'interval', minutes: 1, from: new Date(Date.now() - 600_000).toISOString() },
    work: {
      kind: 'action',
      action: { tool, arguments: { options: { labels: ['nightly'] } } },
      report: 'direct',
    },
    reporting: 'every-result',
    maxActive: 1,
    missed: 'latest',
    destination: `${name}-thread`,
    access: { tools: [], history: false, memory: false, ownExecutions: false },
  };
}

/** Reads or writes the store through a connection of the test's own. */
function withStore<A, E>(program: Effect.Effect<A, E, ThreadStore>): Promise<A> {
  return Effect.runPromise(program.pipe(Effect.provide(threadStoreLayer({ file: storeFile }))));
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-schedule-boot-'));
  storeFile = join(directory, 'odin.db');
  const configFile = join(directory, 'odin.config.json');
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model,
        connections: ['fleet', 'vault'],
      },
      store: { file: storeFile },
      connections: [
        // One server, two Connections: its `env` tool is a read through one and consequential through the other.
        {
          name: 'fleet',
          stdio: { command: 'node', args: [stdioServer], env: ['PATH'] },
          tools: { env: 'read' },
        },
        { name: 'vault', stdio: { command: 'node', args: [stdioServer], env: ['PATH'] } },
      ],
    }),
  );
  // The Schedules were saved before this server process started.
  const at = new Date(Date.now() - 600_000).toISOString();
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({
        _tag: 'ConfigureAgent',
        agent: { name: 'Odin', instructions: 'You are Odin.', model },
      });
      for (const [scheduleId, tool] of [
        ['direct', 'fleet_env'],
        ['asks', 'vault_env'],
      ] as const) {
        const definition = everyMinute(scheduleId, tool);
        yield* store.executeAll([
          { _tag: 'OpenThread', threadId: definition.destination, agentName: 'Odin' },
          { _tag: 'CreateSchedule', scheduleId, agentName: 'Odin', definition, active: true, at },
        ]);
      }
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

/** Polls `read` until `done` holds, for up to a minute, because a busy host is slow. */
async function eventually<A>(read: () => Promise<A>, done: (value: A) => boolean): Promise<A> {
  const until = Date.now() + 60_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > until) {
      return value;
    }
    await sleep(100);
  }
}

const executionsOf = (scheduleId: string) =>
  withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      return yield* store.executions({ scheduleId });
    }),
  );

test('at boot the scheduler runs the latest missed firing and delivers its report, with no browser', async () => {
  // Under the development server the entry loads at the first request of any kind.
  await fetch(appUrl('/api/threads'));
  const [direct] = await eventually(
    () => executionsOf('direct'),
    (found) => typeof found[0]?.deliveredAt === 'string',
  );
  expect(direct).toMatchObject({ catchUp: true, outcome: 'reported' });
  expect(direct?.report?.text).toContain('PATH');
  const reports = await withStore(
    Effect.flatMap(ThreadStore, (store) => store.threadMessages('direct-thread')),
  );
  expect(reports.filter(({ role }) => role === 'report')).toHaveLength(1);
});

test('an execution waiting for Approval continues when the owner answers over HTTP', async () => {
  const [waiting] = await eventually(
    () => executionsOf('asks'),
    (found) => found.length > 0,
  );
  const executionId = waiting?.id ?? '';
  const approvals = await eventually(
    () => withStore(Effect.flatMap(ThreadStore, (store) => store.approvals(executionId))),
    (found) => found.length > 0,
  );
  const page = await fetch(appUrl('/api/schedules?scheduleId=asks'));
  expect(await page.json()).toMatchObject({
    executions: [{ id: executionId, state: 'waiting', waitingSince: approvals[0]?.requestedAt }],
  });
  // The run's page gets what the slip needs to show every argument.
  const run = await fetch(appUrl(`/api/schedules?scheduleId=asks&executionId=${executionId}`));
  expect(await run.json()).toMatchObject({
    execution: {
      approvals: [
        { question: 'Let vault run env?', arguments: '{"options":{"labels":["nightly"]}}' },
      ],
    },
  });
  // A refused deletion must leave this execution reachable for the same answer.
  const deletion = await fetch(appUrl('/api/schedules'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'delete', scheduleId: 'asks' }),
  });
  expect(deletion.status).toBe(409);
  expect(await deletion.json()).toEqual({
    error: 'A run is still active. Finish or stop active runs before deleting this Schedule.',
  });
  const response = await fetch(appUrl('/api/chat/approval'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      threadId: executionId,
      approvalId: approvals[0]?.id,
      answer: 'approved',
    }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ activeRun: null, execution: executionId });
  const ended = await eventually(
    () =>
      withStore(
        Effect.flatMap(ThreadStore, (store) =>
          Effect.map(store.execution(executionId), Option.getOrUndefined),
        ),
      ),
    (found) => typeof found?.deliveredAt === 'string',
  );
  expect(ended).toMatchObject({ outcome: 'reported' });
  expect(ended?.report?.text).toContain('PATH');
  expect(ended?.report?.text).not.toContain('The owner approved this tool call');
});
