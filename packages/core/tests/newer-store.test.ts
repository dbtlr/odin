import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Effect, Layer } from 'effect';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { ThreadStore, threadStoreLayer } from '../src/thread-store/store.ts';

// A store that a newer Odin has migrated (docs/thread-store.md, "The database file").

let directory = '';
let file = '';
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'odin-newer-'));
  file = join(directory, 'odin.db');
});
afterEach(() => {
  rmSync(directory, { recursive: true });
});

const open = ThreadStore.pipe(
  Effect.asVoid,
  Effect.provide(Layer.suspend(() => threadStoreLayer({ file }))),
);

function inStore<A>(work: (db: DatabaseSync) => A): A {
  const db = new DatabaseSync(file);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

const contents = () =>
  inStore((db) => ({
    schema: db.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name').all(),
    migrations: db.prepare('SELECT * FROM effect_sql_migrations ORDER BY migration_id').all(),
  }));

test('a store with a migration this server does not know is refused and left as it was', async () => {
  await Effect.runPromise(open);
  inStore((db) =>
    db.exec("INSERT INTO effect_sql_migrations (migration_id, name) VALUES (9999, 'from_later')"),
  );
  const before = contents();

  expect(await Effect.runPromise(Effect.flip(open))).toMatchObject({ _tag: 'StoreTooNew', file });

  expect(contents()).toEqual(before);
});

test('a store this server migrated opens again', async () => {
  await Effect.runPromise(open);
  const before = contents();

  await Effect.runPromise(open);

  expect(contents()).toEqual(before);
});
