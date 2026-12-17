import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { Effect, Option } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, modelSelection, openTurn, owner, tempStoreRunner } from './fixtures.ts';
import { compactThread } from './fixtures/compaction.ts';

const withStore = tempStoreRunner();
const run = promisify(execFile);

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
const pngId = createHash('sha256').update(pngBytes).digest('hex');

/** A request body as the OpenAI-compatible adapter writes it for `messages`. */
function requestBody(messages: ReadonlyArray<unknown>): string {
  return JSON.stringify({
    model: 'test-model',
    messages: [{ role: 'system', content: agent.instructions }, ...messages],
    stream: true,
  });
}

const imageMessage = {
  role: 'user',
  content: [
    { type: 'text', text: 'Look.' },
    {
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}` },
    },
  ],
};

/** One Model call of Run r1 that sent `body`, ended with `outcome`. */
const modelCall = (id: string, body: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.startModelCall({
      id,
      runId: 'r1',
      threadId: 't1',
      step: 1,
      purpose: 'reply',
      ...modelSelection,
      startedAt: '2026-12-14T10:00:00.000Z',
    });
    yield* store.recordContext({ modelCallId: id, threadId: 't1', body });
  });

/** Thread t1 whose Input carries an image, with Run r1 running. */
const turnWithImage = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.executeAll([
    { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' },
    {
      _tag: 'ReceiveInput',
      threadId: 't1',
      inputId: 'i1',
      principal: owner,
      input: { kind: 'chat', text: 'Look.' },
      attachments: [
        {
          kind: 'new',
          ref: { id: pngId, name: 'a.png', contentType: 'image/png', size: pngBytes.length },
          bytes: pngBytes,
        },
      ],
    },
    { _tag: 'StartRun', threadId: 't1', runId: 'r1', inputId: 'i1', inForce },
  ]);
});

/** Every row of the tables beside the log, and the context pointers. */
const records = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    modelCalls: yield* sql`SELECT * FROM model_calls ORDER BY id`,
    contexts: yield* sql`SELECT * FROM contexts ORDER BY model_call_id`,
    entries: yield* sql`SELECT * FROM context_entries ORDER BY model_call_id, position`,
    parts: yield* sql`SELECT * FROM context_parts ORDER BY hash`,
    pointers: yield* sql`SELECT * FROM context_pointers ORDER BY thread_id`,
  };
});

test("a Context reproduces the request byte for byte and names the image's bytes by content id", async () => {
  const body = requestBody([imageMessage]);

  const result = await withStore(
    Effect.gen(function* () {
      yield* turnWithImage;
      yield* modelCall('c1', body);
      const store = yield* ThreadStore;
      const sql = yield* SqlClient.SqlClient;
      const parts = yield* sql<{ body: string }>`SELECT body FROM context_parts`;
      return { reproduced: yield* store.contextRequest('c1'), parts };
    }),
  );

  expect(result.reproduced).toEqual(Option.some(body));
  expect(result.parts.map(({ body: part }) => part).join('')).not.toContain(
    Buffer.from(pngBytes).toString('base64'),
  );
});

test('reopening a covered Attachment keeps its bytes out of the stored Context', async () => {
  const body = requestBody([imageMessage]);
  await withStore(
    Effect.gen(function* () {
      yield* turnWithImage;
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'CompleteRun', runId: 'r1' },
        {
          _tag: 'ReceiveInput',
          threadId: 't1',
          inputId: 'i2',
          principal: owner,
          input: { kind: 'chat', text: 'Look again.' },
        },
        { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
      ]);
      yield* compactThread({
        _tag: 'CompactThread',
        runId: 'r2',
        modelCallId: 'c1',
        through: 3,
        next: 6,
        summary: 'The owner sent a.png.',
      });
      yield* store.executeAll([
        {
          _tag: 'RecordAssistantMessage',
          runId: 'r2',
          step: 1,
          modelCallId: 'c2',
          messageId: 'm1',
          text: '',
          toolCalls: [
            { id: 'read', name: 'read_attachment', arguments: JSON.stringify({ id: pngId }) },
          ],
        },
        {
          _tag: 'EndToolCall',
          runId: 'r2',
          step: 2,
          toolCallId: 'read',
          outcome: 'returned',
          content: JSON.stringify({ reopenedAttachment: pngId }),
          durationMs: 1,
        },
      ]);
      expect(yield* store.threadAttachments('t1')).toMatchObject([
        { sequence: 3, attachments: [{ id: pngId, name: 'a.png' }] },
      ]);
      expect(yield* store.returnedAttachmentReads('t1')).toEqual([
        { id: 'read', contentId: pngId },
      ]);
      yield* store.startModelCall({
        id: 'c3',
        runId: 'r2',
        threadId: 't1',
        step: 3,
        purpose: 'reply',
        ...modelSelection,
        startedAt: '2026-12-17T12:00:00Z',
      });
      yield* store.recordContext({ modelCallId: 'c3', threadId: 't1', body });
      expect(yield* store.contextRequest('c3')).toEqual(Option.some(body));
      expect(JSON.stringify((yield* records).parts)).not.toContain(
        Buffer.from(pngBytes).toString('base64'),
      );
    }),
  );
});

test('each distinct part is stored once, whichever Model calls sent it', async () => {
  const first = requestBody([imageMessage]);
  const second = requestBody([imageMessage, { role: 'assistant', content: 'Seen.' }]);

  const { entries, parts } = await withStore(
    Effect.gen(function* () {
      yield* turnWithImage;
      yield* modelCall('c1', first);
      yield* modelCall('c2', second);
      return yield* records;
    }),
  );

  expect(entries).toHaveLength(5);
  expect(parts).toHaveLength(3);
});

test('rebuilding the projections leaves the Model call and Context tables unchanged and gives the same context pointer', async () => {
  const [before, after] = await withStore(
    Effect.gen(function* () {
      yield* turnWithImage;
      yield* modelCall('c1', requestBody([imageMessage]));
      const store = yield* ThreadStore;
      yield* store.endModelCall(
        {
          id: 'c1',
          endedAt: '2026-12-14T10:00:01.000Z',
          outcome: 'finished',
          firstChunkMs: 40,
          usage: { totalTokens: 9 },
          finishReason: 'stop',
          error: null,
          response: [{ messageId: 'm1', text: 'A PNG.' }],
        },
        [
          {
            _tag: 'RecordAssistantMessage',
            runId: 'r1',
            step: 1,
            modelCallId: 'c1',
            messageId: 'm1',
            text: 'A PNG.',
          },
        ],
      );
      const kept = yield* records;
      yield* store.rebuildProjections;
      return [kept, yield* records] as const;
    }),
  );

  expect(before.modelCalls).toHaveLength(1);
  expect(before.pointers).toEqual([{ thread_id: 't1', sequence: 2, summary: null }]);
  expect(after).toEqual(before);
});

test("a Thread's context pointer starts at its first event, and the model's context is read from it", async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      const pointer = yield* store.contextPointer('t1');
      const opened = (yield* store.events).find(({ event }) => event._tag === 'ThreadOpened');
      const fromStart = yield* threadModelMessages('t1');
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
      yield* store.executeAll([
        {
          _tag: 'ReceiveInput',
          threadId: 't1',
          inputId: 'i2',
          principal: owner,
          input: { kind: 'chat', text: 'And now?' },
        },
        { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
      ]);
      yield* compactThread({
        _tag: 'CompactThread',
        runId: 'r2',
        modelCallId: 'c1',
        through: 3,
        next: 6,
        summary: 'The owner said hello.',
      });
      return {
        pointer,
        opened: opened?.sequence,
        fromStart,
        fromPointer: yield* threadModelMessages('t1'),
        shown: (yield* store.threadMessages('t1')).map(({ text }) => text),
      };
    }),
  );

  expect(result.pointer).toEqual(Option.some(result.opened));
  expect(result.fromStart).toEqual([{ role: 'user', content: 'Hello?' }]);
  expect(result.fromPointer).toEqual([
    { role: 'assistant', content: expect.stringContaining('The owner said hello.') },
    { role: 'user', content: 'And now?' },
  ]);
  // The history itself keeps every message.
  expect(result.shown).toEqual(['Hello?', 'And now?']);
});

test('another process reads the store file while the store holds a write transaction open', async () => {
  const read = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      const sql = yield* SqlClient.SqlClient;
      const [file] = yield* sql<{
        file: string;
      }>`SELECT file FROM pragma_database_list WHERE name = 'main'`;
      // The reader opens the file read-only with no busy wait, so a lock would fail it at once.
      const reader = `
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(process.argv[1], { readOnly: true });
        const mode = db.prepare('PRAGMA journal_mode').get().journal_mode;
        const runs = db.prepare('SELECT id, status FROM runs').all();
        process.stdout.write(JSON.stringify({ mode, runs }));
      `;
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE runs SET status = 'completed' WHERE id = 'r1'`;
          return yield* Effect.promise(() =>
            run(process.execPath, ['-e', reader, file?.file ?? ''], { timeout: 10_000 }),
          );
        }),
      );
    }),
  );

  // The reader sees the last committed state, not the write in progress.
  expect(JSON.parse(read.stdout)).toEqual({
    mode: 'wal',
    runs: [{ id: 'r1', status: 'running' }],
  });
});

test('upgrading a store with a recorded reply gives its Run the step a rebuild gives it', async () => {
  // A completed turn as a store from before the step records holds it:
  // version 1 events, and none of the tables and columns the migration adds.
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* store.executeAll([
        {
          _tag: 'RecordAssistantMessage',
          runId: 'r1',
          step: 1,
          modelCallId: 'c1',
          messageId: 'm1',
          text: 'Hi.',
          toolCalls: [],
        },
        { _tag: 'CompleteRun', runId: 'r1' },
      ]);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE events SET version = 1, payload = json_remove(payload, '$.step', '$.modelCallId', '$.toolCalls') WHERE type = 'AssistantMessageRecorded'`;
      yield* sql`UPDATE events SET version = 1, payload = json_remove(payload, '$.inForce') WHERE type = 'RunStarted'`;
      for (const table of [
        'model_calls',
        'contexts',
        'context_entries',
        'context_parts',
        'context_pointers',
        'tool_calls',
        'policy_tables',
      ]) {
        yield* sql`DROP TABLE ${sql(table)}`;
      }
      for (const column of ['live_output', 'last_step', 'last_reply_step', 'continued_at_step']) {
        yield* sql`ALTER TABLE runs DROP COLUMN ${sql(column)}`;
      }
      for (const column of ['tool_calls', 'tool_call_id']) {
        yield* sql`ALTER TABLE messages DROP COLUMN ${sql(column)}`;
      }
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 6`;
    }),
  );

  const [upgraded, rebuilt] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const before = yield* store.run('r1');
      yield* store.rebuildProjections;
      return [before, yield* store.run('r1')] as const;
    }),
  );

  expect(upgraded).toEqual(rebuilt);
  expect(upgraded).toMatchObject({ value: { status: 'completed', lastStep: 1 } });
});

test('upgrading a store fills the new Run columns and context pointers as a rebuild would', async () => {
  // A turn whose Run is still running, in a store taken back to before the
  // step records: the next open runs the migration again on it.
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      const sql = yield* SqlClient.SqlClient;
      for (const table of [
        'model_calls',
        'contexts',
        'context_entries',
        'context_parts',
        'context_pointers',
        'tool_calls',
        'policy_tables',
      ]) {
        yield* sql`DROP TABLE ${sql(table)}`;
      }
      for (const column of ['live_output', 'last_step', 'last_reply_step', 'continued_at_step']) {
        yield* sql`ALTER TABLE runs DROP COLUMN ${sql(column)}`;
      }
      for (const column of ['tool_calls', 'tool_call_id']) {
        yield* sql`ALTER TABLE messages DROP COLUMN ${sql(column)}`;
      }
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 6`;
    }),
  );

  const [upgraded, rebuilt] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const read = Effect.all([store.run('r1'), store.contextPointer('t1')]);
      const before = yield* read;
      yield* store.rebuildProjections;
      return [before, yield* read] as const;
    }),
  );

  expect(upgraded).toEqual(rebuilt);
  expect(upgraded[0]).toMatchObject({ value: { liveOutput: 'r1', lastStep: 0 } });
  expect(upgraded[1]).toEqual(Option.some(2));
});
