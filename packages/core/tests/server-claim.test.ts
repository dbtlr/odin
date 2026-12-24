import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { claimStore } from '../src/thread-store/server-claim.ts';
import { ThreadStore, threadStoreLayer } from '../src/thread-store/store.ts';
import { agent } from './fixtures.ts';

// The claims of this test's own process last until it ends, so each test uses
// a store file of its own.

const run = promisify(execFile);
const claimScript = fileURLToPath(new URL('fixtures/claim-store.ts', import.meta.url));

let directory = '';
let file = '';
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'odin-claim-'));
  file = join(directory, 'odin.db');
});
afterEach(() => {
  rmSync(directory, { recursive: true });
});

/** What another process gets when it claims the store at `path`. */
async function claimElsewhere(path: string): Promise<string> {
  const { stdout } = await run(process.execPath, [claimScript, path], { timeout: 60_000 });
  return stdout;
}

const claim = (path: string) => Effect.runPromise(claimStore(path));

test('a process that exits leaves the store free for the next one', async () => {
  expect(await claimElsewhere(file)).toBe('claimed');
  expect(await claimElsewhere(file)).toBe('claimed');
});

test('a claim holds against another process and not against another store', async () => {
  await claim(file);

  expect(await claimElsewhere(file)).toBe('StoreInUse');
  expect(await claimElsewhere(join(directory, 'other.db'))).toBe('claimed');
});

test('a claim keeps one empty file beside the store', async () => {
  await claim(file);

  expect(readdirSync(directory).toSorted()).toEqual(['odin.db', 'odin.db.lock']);
  expect(statSync(`${file}.lock`).size).toBe(0);
});

test('a reloaded module claims the store its process already holds, and the claim still holds', async () => {
  await claim(file);
  vi.resetModules();
  const reloaded = await import('../src/thread-store/server-claim.ts');
  expect(reloaded.claimStore).not.toBe(claimStore);

  await Effect.runPromise(reloaded.claimStore(file));

  expect(await claimElsewhere(file)).toBe('StoreInUse');
});

test.each([
  ['a link to the file', 'link.db', 'file'],
  ['a link to its directory', 'linked/odin.db', 'directory'],
] as const)('%s names the same store, even before the store exists', async (_, path, target) => {
  const real = join(directory, 'real');
  mkdirSync(real);
  if (target === 'file') {
    symlinkSync(join(real, 'odin.db'), join(directory, 'link.db'));
  } else {
    symlinkSync(real, join(directory, 'linked'));
  }

  await claim(join(directory, path));

  expect(await claimElsewhere(join(real, 'odin.db'))).toBe('StoreInUse');
});

test('a claimed store opens and reads as usual, and closing it keeps the claim', async () => {
  await claim(file);
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
    }).pipe(Effect.provide(threadStoreLayer({ file }))),
  );

  const db = new DatabaseSync(file, { readOnly: true });
  const count = db.prepare('SELECT count(*) AS events FROM events').get();
  db.close();

  expect(count).toEqual({ events: 1 });
  expect(await claimElsewhere(file)).toBe('StoreInUse');
});

test('a store whose directory is missing is unreadable, not in use', async () => {
  expect(await claimElsewhere(join(directory, 'missing', 'odin.db'))).toBe('StoreError');
});
