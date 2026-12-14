import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import type { SqlClient } from 'effect/sql';
import { afterEach, beforeEach } from 'vite-plus/test';
import { threadStoreLayer } from '../src/thread-store/store.ts';
import type { ThreadStore } from '../src/thread-store/store.ts';

export { agent, inForce, modelSelection, openTurn, owner } from './fixtures/store-commands.ts';

export { toolCallIds } from './fixtures/test-tools.ts';

/**
 * Gives each test of the calling file its own Thread store file, and returns a
 * function that opens the store on it, runs a program, and closes the store.
 */
export function tempStoreRunner(): <A, E>(
  program: Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>,
) => Promise<A> {
  let directory = '';
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'odin-thread-store-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true });
  });
  return (program) =>
    Effect.runPromise(
      program.pipe(Effect.provide(threadStoreLayer({ file: join(directory, 'odin.db') }))),
    );
}
