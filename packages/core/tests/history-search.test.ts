import { Effect } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, tempStoreRunner } from './fixtures.ts';
import { record, turn } from './fixtures/history.ts';

const withStore = tempStoreRunner();

// A fixed set of Threads. Only the third Thread has both of “deploy” and
// “window”; “window” is said in two Threads and “deploy” in three, so the
// rarer word counts for more when a Thread has only one of them. The other
// Threads are there so that the words are rare in the whole history, as they
// are in a real one.
const unrelated = ['lunch', 'garden', 'invoices', 'holiday', 'backups', 'tyres'].map((subject, i) =>
  turn({
    thread: `tf${i}`,
    n: 1,
    said: `Remind me about ${subject}.`,
    replied: `Noted: ${subject}.`,
  }),
);
const fixedSet = [
  ...unrelated,
  turn({ thread: 'ta', n: 1, said: 'Deploy the site on Friday.', replied: 'Okay.' }),
  turn({ thread: 'tb', n: 1, said: 'The deploy broke the login page.', replied: 'Okay.' }),
  turn({ thread: 'tc', n: 1, said: 'Move the deploy window to Tuesday.', replied: 'Okay.' }),
  turn({ thread: 'td', n: 1, said: 'Clean the window of the shed.', replied: 'Okay.' }),
];

test('search ranks passages by how well they match, the rarer word counting for more', async () => {
  const found = await withStore(
    Effect.gen(function* () {
      const store = yield* record(...fixedSet);
      return yield* store.searchHistory({ agentName: agent.name, query: 'deploy window' });
    }),
  );

  expect(found.passages.map(({ threadId }) => threadId)).toEqual(['tc', 'td', 'ta', 'tb']);
  expect(found.passages[0]).toMatchObject({
    threadId: 'tc',
    title: 'Move the deploy window to Tuesday.',
    by: 'owner',
    text: 'Move the deploy window to Tuesday.',
    at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
  });
  expect(found.more).toBe(false);
});

test('search says who wrote a passage: the owner or the Agent', async () => {
  const found = await withStore(
    Effect.gen(function* () {
      const store = yield* record(
        turn({ thread: 'ta', n: 1, said: 'What is the plan?', replied: 'The plan is zebra.' }),
      );
      return yield* store.searchHistory({ agentName: agent.name, query: 'zebra' });
    }),
  );

  expect(found.passages).toMatchObject([{ by: 'agent', text: 'The plan is zebra.' }]);
});

test('search pages its results and says when there are more', async () => {
  const [first, second] = await withStore(
    Effect.gen(function* () {
      const store = yield* record(...fixedSet);
      return [
        yield* store.searchHistory({ agentName: agent.name, query: 'deploy window', limit: 3 }),
        yield* store.searchHistory({
          agentName: agent.name,
          query: 'deploy window',
          limit: 3,
          skip: 3,
        }),
      ] as const;
    }),
  );

  expect(first.passages.map(({ threadId }) => threadId)).toEqual(['tc', 'td', 'ta']);
  expect(first.more).toBe(true);
  expect(second.passages.map(({ threadId }) => threadId)).toEqual(['tb']);
  expect(second.more).toBe(false);
});

test('a query of characters the search engine reads as syntax searches for its words and never fails', async () => {
  const queries = [
    '"deploy',
    'deploy-window',
    'title:deploy',
    'depl*',
    'deploy AND',
    'NOT window',
    'deploy OR window',
    'NEAR(deploy window)',
    '(deploy',
    "it's a ^deploy",
    '"" ""',
    '***',
    '',
    '   ',
  ];
  const results = await withStore(
    Effect.gen(function* () {
      const store = yield* record(...fixedSet);
      return yield* Effect.forEach(queries, (query) =>
        store.searchHistory({ agentName: agent.name, query }),
      );
    }),
  );

  // Each query is its words, whatever else is in it: a word that no Thread
  // says (“title”, “depl”, “AND”, “NEAR”) matches nothing and the rest still do.
  const deploy = ['ta', 'tb', 'tc'];
  const either = ['ta', 'tb', 'tc', 'td'];
  const threads = results.map(({ passages }) => passages.map(({ threadId }) => threadId).sort());
  expect(threads).toEqual([
    deploy, // "deploy
    either, // deploy-window
    deploy, // title:deploy
    [], // depl*: no word “depl”, and no prefix search
    deploy, // deploy AND
    ['tc', 'td'], // NOT window
    either, // deploy OR window
    either, // NEAR(deploy window)
    deploy, // (deploy
    deploy, // it's a ^deploy
    [], // "" ""
    [], // ***
    [], // an empty query
    [], // a blank query
  ]);
});

test('the search table a rebuild gives equals the one kept live', async () => {
  const [live, rebuilt] = await withStore(
    Effect.gen(function* () {
      const store = yield* record(
        ...fixedSet,
        turn({ thread: 'ta', n: 2, said: 'And the tests?', replied: 'The tests pass.' }),
      );
      const sql = yield* SqlClient.SqlClient;
      const table = sql`SELECT rowid, text, thread_id, author FROM history_search ORDER BY rowid`;
      const before = yield* table;
      yield* store.rebuildProjections;
      return [before, yield* table] as const;
    }),
  );

  expect(live.length).toBe(fixedSet.length * 2 + 2);
  expect(rebuilt).toEqual(live);
});

test('an upgraded store has the search table a rebuild gives', async () => {
  // A store from before the search table: the table does not exist and its
  // migration has not run. The next open runs it on the log.
  await withStore(
    Effect.gen(function* () {
      yield* record(...fixedSet);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TABLE history_search`;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 9`;
    }),
  );

  const [upgraded, rebuilt] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const sql = yield* SqlClient.SqlClient;
      const table = sql`SELECT rowid, text, thread_id, author FROM history_search ORDER BY rowid`;
      const before = yield* table;
      yield* store.rebuildProjections;
      return [before, yield* table] as const;
    }),
  );

  expect(upgraded.length).toBe(fixedSet.length * 2);
  expect(upgraded).toEqual(rebuilt);
});
