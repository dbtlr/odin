import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, resolveConfig } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

// The development server serves files under the app's directory, where the
// default store sits. Reading the lock file there would drop the server's
// claim on its store (docs/thread-store.md, "The server's claim").

const root = fileURLToPath(new URL('..', import.meta.url));
let directory: string;
let app: ViteDevServer;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-dev-files-'));
  await mkdir(join(directory, 'odin.db.memory'));
  app = await createServer({
    root,
    logLevel: 'silent',
    server: { port: 0, fs: { allow: [root, directory] } },
  });
  await app.listen();
});

afterAll(async () => {
  await app.close();
  await rm(directory, { recursive: true });
});

/** The status the development server answers for a file in a directory it may serve. */
async function statusOf(file: string) {
  await writeFile(join(directory, file), 'contents');
  const url = new URL(`/@fs${join(directory, file)}`, app.resolvedUrls?.local[0]);
  return (await fetch(url)).status;
}

test.each([
  'odin.db',
  'odin.db.lock',
  'odin.db-wal',
  'odin.db-shm',
  'odin.db.memory/note.md',
  'renamed.sqlite.lock',
])('the development server refuses %s', async (file) => {
  expect(await statusOf(file)).toBe(403);
});

test('the development server still serves other files, and refuses what Vite refuses by default', async () => {
  expect(await statusOf('notes.txt')).toBe(200);
  const defaults = await resolveConfig({ configFile: false }, 'serve');
  expect(app.config.server.fs.deny).toEqual(expect.arrayContaining(defaults.server.fs.deny));
});
