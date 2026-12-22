import { appendFileSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Data, Effect } from 'effect';
import { StoreError } from './store.ts';

/** Another server process has claimed the Thread store. */
export class StoreInUse extends Data.TaggedError('StoreInUse')<{ readonly file: string }> {}

// SQLite's result code when another connection holds the lock.
const sqliteBusy = 5;

// The claims this process holds, by the store file's real path. A module
// reload under the development server opens the store again in the same
// process, so the claims live on globalThis. Nothing closes them: the
// operating system releases them when the process ends, however it ends.
const claimsKey = Symbol.for('@odin/core/server-claims');
const processGlobal: typeof globalThis & { [claimsKey]?: Map<string, DatabaseSync> } = globalThis;
const claims = (processGlobal[claimsKey] ??= new Map<string, DatabaseSync>());

/**
 * Claims the Thread store at `file` for this server process until the process
 * ends, or fails with StoreInUse and leaves the store as it is
 * (docs/thread-store.md, "The server's claim"). Claiming a store this process
 * already holds succeeds. The server claims the store before it opens it;
 * reading the store file needs no claim.
 */
export function claimStore(file: string): Effect.Effect<void, StoreInUse | StoreError> {
  return Effect.try({
    try: () => {
      const path = realStorePath(file);
      if (!claims.has(path)) {
        claims.set(path, holdLock(`${path}.lock`));
      }
    },
    catch: (cause) =>
      isBusy(cause) ? new StoreInUse({ file }) : new StoreError({ message: String(cause) }),
  });
}

/**
 * The store file with every symbolic link resolved, so that a link to a store
 * names the store's own lock. A hard link has a path of its own, and so a lock
 * of its own. A missing file is created empty, because a link to it resolves
 * only once it exists.
 */
function realStorePath(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    appendFileSync(file, '');
    return realpathSync.native(file);
  }
}

/**
 * Takes SQLite's exclusive lock on the empty database at `path` and returns
 * the connection that holds it. Never open this file except through SQLite:
 * closing a file descriptor on it that SQLite did not open, such as one from
 * node:fs, releases this process's lock.
 */
function holdLock(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    // The transaction writes nothing, so its journal needs no file of its own.
    db.exec('PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function isBusy(cause: unknown): boolean {
  return cause instanceof Error && 'errcode' in cause && cause.errcode === sqliteBusy;
}
