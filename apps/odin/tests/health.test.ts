import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ThreadStore, threadStoreLayer } from '@odin/core';
import { Effect } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test, vi } from 'vite-plus/test';
import packageJson from '../package.json' with { type: 'json' };

// The health check (docs/configuration.md, "Health") of a server that starts
// with no configuration, then finds a store that a newer Odin has migrated.

const { version } = packageJson;
const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
let app: ViteDevServer;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-health-'));
  process.env['ODIN_CONFIG'] = join(directory, 'odin.config.json');
  app = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    server: { port: 0 },
  });
  await app.listen();
});

afterAll(async () => {
  await app.close();
  await rm(directory, { recursive: true });
});

const health = (method = 'GET') =>
  fetch(new URL('/health', app.resolvedUrls?.local[0]), { method });

/** The answer to a health check, and every line the server logged until then. */
async function check() {
  const response = await health();
  const logged = errors.mock.calls.map(([line]) => String(line));
  errors.mockClear();
  return { status: response.status, body: await response.json(), logged };
}

function changeMigrations(sql: string) {
  const db = new DatabaseSync(join(directory, 'odin.db'));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

test('a health check says whether the store is open, and the log says why not, once for each reason', async () => {
  const unavailable = { status: 503, body: { status: 'unavailable', version } };
  const noConfig = await check();
  expect(noConfig).toMatchObject(unavailable);
  expect(noConfig.logged).toEqual([expect.stringContaining('No Odin config at')]);
  expect(await check()).toEqual({ ...unavailable, logged: [] });

  const file = join(directory, 'odin.db');
  await Effect.runPromise(
    ThreadStore.pipe(Effect.asVoid, Effect.provide(threadStoreLayer({ file }))),
  );
  changeMigrations("INSERT INTO effect_sql_migrations (migration_id, name) VALUES (9999, 'later')");
  await writeFile(
    join(directory, 'odin.config.json'),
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
      },
      store: { file },
    }),
  );
  const tooNew = await check();
  expect(tooNew).toMatchObject(unavailable);
  expect(tooNew.logged).toEqual([
    `Odin could not open its Thread store: A newer version of Odin has changed the Thread store at ${file}, and this version cannot use it. Stop this server, then run the newer version, or restore a backup from before the update.`,
  ]);
  expect(await check()).toEqual({ ...unavailable, logged: [] });

  changeMigrations('DELETE FROM effect_sql_migrations WHERE migration_id = 9999');
  expect(await check()).toMatchObject({ status: 200, body: { status: 'ok', version } });
  const head = await health('HEAD');
  expect([head.status, await head.text()]).toEqual([200, '']);
});
