import { createHash } from 'node:crypto';
import { Effect, Exit, Option } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import type { AttachmentInput } from '../src/thread-store/decider.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, owner, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const logBytes = new TextEncoder().encode('one\ntwo\n');
const idOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const newImage: AttachmentInput = {
  kind: 'new',
  ref: { id: idOf(pngBytes), name: 'shot.png', contentType: 'image/png', size: pngBytes.length },
  bytes: pngBytes,
};
const newLog: AttachmentInput = {
  kind: 'new',
  ref: {
    id: idOf(logBytes),
    name: 'cliproxy.log',
    contentType: 'text/plain; charset=utf-8',
    size: logBytes.length,
  },
  bytes: logBytes,
};

/** One chat turn on Thread `threadId` with `attachments`, starting Run `runId`. */
function turn({
  threadId = 't1',
  inputId,
  runId,
  text = '',
  attachments,
}: {
  readonly threadId?: string;
  readonly inputId: string;
  readonly runId: string;
  readonly text?: string;
  readonly attachments: ReadonlyArray<AttachmentInput>;
}) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* store.executeAll([
      { _tag: 'OpenThread', threadId, agentName: 'Odin' },
      {
        _tag: 'ReceiveInput',
        threadId,
        inputId,
        principal: owner,
        input: { kind: 'chat', text },
        attachments,
      },
      { _tag: 'StartRun', threadId, runId, inputId, inForce },
    ]);
  });
}

const configure = Effect.flatMap(ThreadStore, (store) =>
  store.execute({ _tag: 'ConfigureAgent', agent }),
);

const url = (id: string) => `/api/attachments/${id}`;

const contentOf = (id: string) =>
  Effect.flatMap(ThreadStore, (store) => store.attachmentContent(id));

test('an Input with new attachments stores their bytes and names them in its message', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      const recorded = yield* turn({
        inputId: 'i1',
        runId: 'r1',
        text: 'Look.',
        attachments: [newImage, newLog],
      });
      return {
        event: recorded.find(({ event }) => event._tag === 'InputReceived')?.event,
        messages: yield* store.threadMessages('t1'),
        image: yield* contentOf(newImage.ref.id),
        log: yield* contentOf(newLog.ref.id),
      };
    }),
  );

  const refs = [newImage.ref, newLog.ref];
  expect(result.event).toMatchObject({ input: { kind: 'chat', text: 'Look.', attachments: refs } });
  expect(result.messages).toEqual([
    {
      sequence: 3,
      role: 'user',
      text: 'Look.',
      attachments: refs,
      toolCalls: [],
      toolCallId: null,
    },
  ]);
  expect(result.image).toEqual(Option.some({ contentType: 'image/png', bytes: pngBytes }));
  expect(result.log).toEqual(
    Option.some({ contentType: 'text/plain; charset=utf-8', bytes: logBytes }),
  );
});

test('an Input reuses content the store holds, from any Thread, by its id', async () => {
  const messages = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', attachments: [newImage] });
      // The same bytes sent as new again are not an error.
      yield* turn({ threadId: 't2', inputId: 'i2', runId: 'r2', attachments: [newImage] });
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
      yield* turn({
        inputId: 'i3',
        runId: 'r3',
        text: 'Again.',
        attachments: [{ kind: 'stored', id: newImage.ref.id, name: 'renamed.png' }],
      });
      return yield* store.threadMessages('t1');
    }),
  );

  expect(messages.at(-1)).toEqual({
    sequence: expect.any(Number),
    role: 'user',
    text: 'Again.',
    attachments: [{ ...newImage.ref, name: 'renamed.png' }],
    toolCalls: [],
    toolCallId: null,
  });
});

test('reusing content the store does not hold is rejected and records nothing', async () => {
  const [exit, log] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      const rejected = yield* Effect.exit(
        turn({
          inputId: 'i1',
          runId: 'r1',
          attachments: [newLog, { kind: 'stored', id: 'ef'.repeat(32), name: 'gone.png' }],
        }),
      );
      return [rejected, yield* store.events] as const;
    }),
  );

  expect(exit).toMatchObject(Exit.fail(expect.objectContaining({ rule: 'AttachmentNotHeld' })));
  expect(log.map(({ event }) => event._tag)).toEqual(['AgentConfigured']);
  expect(await withStore(contentOf(newLog.ref.id))).toEqual(Option.none());
});

test('a rejected batch writes no content', async () => {
  const exit = await withStore(
    Effect.gen(function* () {
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', text: 'First.', attachments: [] });
      // Run r1 is still running, so this turn's Start Run is rejected.
      return yield* Effect.exit(turn({ inputId: 'i2', runId: 'r2', attachments: [newImage] }));
    }),
  );

  expect(exit).toMatchObject(Exit.fail(expect.objectContaining({ rule: 'ThreadBusy' })));
  expect(await withStore(contentOf(newImage.ref.id))).toEqual(Option.none());
});

test('a transaction that rolls back writes no content', async () => {
  const exit = await withStore(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* configure;
      // Breaks the message projection, which Input received writes after the content.
      yield* sql`DROP TABLE messages`;
      return yield* Effect.exit(turn({ inputId: 'i1', runId: 'r1', attachments: [newImage] }));
    }),
  );

  expect(Exit.isFailure(exit)).toBe(true);
  expect(await withStore(contentOf(newImage.ref.id))).toEqual(Option.none());
});

test('new content whose id is not the hash of its bytes is refused', async () => {
  const exit = await withStore(
    Effect.gen(function* () {
      yield* configure;
      return yield* Effect.exit(
        turn({
          inputId: 'i1',
          runId: 'r1',
          attachments: [{ ...newImage, ref: { ...newImage.ref, id: idOf(logBytes) } }],
        }),
      );
    }),
  );

  expect(exit).toMatchObject(Exit.fail(expect.objectContaining({ _tag: 'StoreError' })));
  expect(await withStore(contentOf(idOf(logBytes)))).toEqual(Option.none());
});

test('rebuilding the projections leaves the content alone and names the same content ids', async () => {
  const [before, after, image] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', text: 'Look.', attachments: [newImage, newLog] });
      const kept = yield* store.threadMessages('t1');
      yield* store.rebuildProjections;
      return [kept, yield* store.threadMessages('t1'), yield* contentOf(newImage.ref.id)] as const;
    }),
  );

  expect(after).toEqual(before);
  expect(after[0]?.attachments.map(({ id }) => id)).toEqual([newImage.ref.id, newLog.ref.id]);
  expect(image).toEqual(Option.some({ contentType: 'image/png', bytes: pngBytes }));
});

test('an Input with no attachments has a message with none', async () => {
  const messages = await withStore(
    Effect.gen(function* () {
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', text: 'Plain.', attachments: [] });
      return yield* Effect.flatMap(ThreadStore, (store) => store.threadMessages('t1'));
    }),
  );

  expect(messages).toEqual([
    { sequence: 3, role: 'user', text: 'Plain.', attachments: [], toolCalls: [], toolCallId: null },
  ]);
});

test('a Thread opened with only attachments takes its title from the first one', async () => {
  const view = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', attachments: [newLog, newImage] });
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
      yield* turn({ inputId: 'i2', runId: 'r2', text: 'And this?', attachments: [newImage] });
      return yield* store.chatView('Odin', 't1');
    }),
  );

  const first = [
    { ...newLog.ref, url: url(newLog.ref.id) },
    { ...newImage.ref, url: url(newImage.ref.id) },
  ];
  const second = [{ ...newImage.ref, url: url(newImage.ref.id) }];
  expect(view.threads).toMatchObject([
    {
      title: 'cliproxy.log',
      titleFromAttachment: true,
      latest: { inputId: 'i2', text: 'And this?', attachments: second },
    },
  ]);
  expect(view.transcript).toMatchObject([
    { inputId: 'i1', text: '', attachments: first },
    { inputId: 'i2', text: 'And this?', attachments: second },
  ]);
});

test('a Thread whose first Input has text takes its title from the text', async () => {
  const view = await withStore(
    Effect.gen(function* () {
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', text: 'Look.', attachments: [newImage] });
      return yield* Effect.flatMap(ThreadStore, (store) => store.chatView('Odin'));
    }),
  );

  expect(view.threads).toMatchObject([{ title: 'Look.', titleFromAttachment: false }]);
});

test('the model sees each message text, then its text files as named blocks, then its images', async () => {
  const messages = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', text: 'Hi.', attachments: [] });
      yield* store.executeAll([
        {
          _tag: 'RecordAssistantMessage',
          runId: 'r1',
          step: 1,
          modelCallId: 'c1',
          messageId: 'm1',
          text: 'Hello.',
        },
        { _tag: 'CompleteRun', runId: 'r1' },
      ]);
      yield* turn({ inputId: 'i2', runId: 'r2', text: 'Look.', attachments: [newImage, newLog] });
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r2' });
      yield* turn({ inputId: 'i3', runId: 'r3', attachments: [newLog] });
      return yield* threadModelMessages('t1');
    }),
  );

  const image = {
    type: 'image',
    source: {
      type: 'data',
      value: Buffer.from(pngBytes).toString('base64'),
      mimeType: 'image/png',
    },
  };
  const logBlock = {
    type: 'text',
    content: '<attachment name="cliproxy.log">\none\ntwo\n\n</attachment>',
  };
  expect(messages).toEqual([
    { role: 'user', content: 'Hi.' },
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: [{ type: 'text', content: 'Look.' }, logBlock, image] },
    { role: 'user', content: [logBlock] },
  ]);
});
