import { createHash } from 'node:crypto';
import { Effect, Exit, Option } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import { readAttachmentTool } from '../src/attachment-tool.ts';
import type { AttachmentInput, Command } from '../src/thread-store/decider.ts';
import { briefMessage, threadModelMessages } from '../src/thread-store/model-messages.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, owner, tempStoreRunner } from './fixtures.ts';
import { compactThread } from './fixtures/compaction.ts';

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
      caller: null,
      report: null,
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
    caller: null,
    report: null,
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
    {
      sequence: 3,
      role: 'user',
      text: 'Plain.',
      attachments: [],
      toolCalls: [],
      toolCallId: null,
      caller: null,
      report: null,
    },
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

const textFile = (name: string, text: string) => {
  const bytes = new TextEncoder().encode(text);
  return {
    kind: 'new' as const,
    ref: { id: idOf(bytes), name, contentType: newLog.ref.contentType, size: bytes.length },
    bytes,
  };
};

test('the receiving Run gets text then images, later Runs get small text and references', async () => {
  const small = textFile('small.log', 'Ω'.repeat(4096));
  const large = textFile('large.log', 'Ω'.repeat(4096) + 'x');
  const [receiving, later] = await withStore(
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
      yield* turn({
        inputId: 'i2',
        runId: 'r2',
        text: 'Look.',
        attachments: [newImage, small, large],
      });
      const current = yield* threadModelMessages('t1');
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r2' });
      yield* turn({ inputId: 'i3', runId: 'r3', attachments: [newLog] });
      return [current, yield* threadModelMessages('t1')] as const;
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
  const look = { type: 'text', content: 'Look.' };
  const smallBlock = {
    type: 'text',
    content: `<attachment name="small.log">\n${'Ω'.repeat(4096)}\n</attachment>`,
  };
  const largeBlock = {
    type: 'text',
    content: `<attachment name="large.log">\n${'Ω'.repeat(4096)}x\n</attachment>`,
  };
  expect(receiving.at(-1)).toEqual({
    role: 'user',
    content: [look, smallBlock, largeBlock, image],
  });
  expect(later).toEqual([
    { role: 'user', content: 'Hi.' },
    { role: 'assistant', content: 'Hello.' },
    {
      role: 'user',
      content: [
        look,
        smallBlock,
        { type: 'text', content: `<attachment name="large.log" id="${large.ref.id}" />` },
        { type: 'text', content: `<attachment name="shot.png" id="${newImage.ref.id}" />` },
      ],
    },
    { role: 'user', content: [logBlock] },
  ]);
});

test('the working brief gives the Agent background and escaped references even when the summary omits them', () => {
  const message = briefMessage('Kept the red one.', [
    { ...newImage.ref, name: 'a&"<b>.png' },
    newLog.ref,
  ]);
  expect(message.role).toBe('assistant');
  expect(message.content).toContain('background');
  expect(message.content).toContain('Kept the red one.');
  expect(message.content).toContain(`name="a&amp;&quot;&lt;b&gt;.png" id="${newImage.ref.id}"`);
  expect(message.content).toContain(`name="cliproxy.log" id="${newLog.ref.id}"`);
});

test('read_attachment returns only a reference in this Thread and hides whether other content exists', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', attachments: [newLog] });
      yield* turn({ threadId: 't2', inputId: 'i2', runId: 'r2', attachments: [newImage] });
      const tool = readAttachmentTool({ store, threadId: 't1' });
      const read = (id: string) =>
        Effect.flatMap(tool.prepare(JSON.stringify({ id, threadId: 't2' })), (call) => call.run);
      return {
        name: tool.name,
        toolClass: tool.toolClass,
        result: yield* read(newLog.ref.id),
        foreign: yield* Effect.flip(read(newImage.ref.id)),
        missing: yield* Effect.flip(read('0'.repeat(64))),
      };
    }),
  );
  expect(result).toMatchObject({ name: 'read_attachment', toolClass: 'read' });
  expect(result.result).toEqual({ reopenedAttachment: newLog.ref.id });
  expect(result.foreign.message).toEqual(result.missing.message);
});

function resultOf(
  step: number,
  toolCallId: string,
  content: string,
  outcome: 'returned' | 'failed' = 'returned',
): Command {
  return { _tag: 'EndToolCall', runId: 'r2', step, toolCallId, outcome, content, durationMs: 1 };
}

test('continuation supplies only successful reads after the whole tool exchange, for this Run only', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* configure;
      yield* turn({ inputId: 'i1', runId: 'r1', attachments: [newImage, newLog] });
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
      yield* turn({ inputId: 'i2', runId: 'r2', text: 'Look again.', attachments: [] });
      yield* compactThread({
        _tag: 'CompactThread',
        runId: 'r2',
        through: 3,
        next: 6,
        summary: 'The initial review is complete.',
        modelCallId: 'summary',
      });
      const [brief] = yield* threadModelMessages('t1');
      expect(brief.content).toContain('The initial review is complete.');
      expect(brief.content).toContain(newLog.ref.id);
      expect(brief.content).not.toContain('one\ntwo');
      const tool = readAttachmentTool({ store, threadId: 't1' });
      const logArgs = JSON.stringify({ id: newLog.ref.id });
      const readLog = yield* tool.prepare(logArgs);
      const args = JSON.stringify({ id: newImage.ref.id });
      const result = JSON.stringify({ reopenedAttachment: newImage.ref.id });
      yield* store.executeAll([
        {
          _tag: 'RecordAssistantMessage',
          runId: 'r2',
          step: 1,
          modelCallId: 'c1',
          messageId: 'm1',
          text: '',
          toolCalls: [
            { id: 'read', name: 'read_attachment', arguments: args },
            { id: 'log', name: 'read_attachment', arguments: logArgs },
            { id: 'failed', name: 'read_attachment', arguments: args },
            { id: 'mismatch', name: 'read_attachment', arguments: logArgs },
            { id: 'other', name: 'lookup', arguments: args },
          ],
        },
        resultOf(2, 'read', `The owner approved this call.\n${result}`),
        resultOf(3, 'log', JSON.stringify(yield* readLog.run)),
        resultOf(4, 'failed', result, 'failed'),
        resultOf(5, 'mismatch', result),
      ]);
      // One call is still open. Even a successful read must wait.
      expect(yield* threadModelMessages('t1')).toHaveLength(7);
      yield* store.execute(resultOf(6, 'other', result));
      yield* store.rebuildProjections;
      const messages = yield* threadModelMessages('t1');
      expect(messages.slice(3)).toMatchObject([
        { role: 'tool', toolCallId: 'read' },
        { role: 'tool', toolCallId: 'log' },
        { role: 'tool', toolCallId: 'failed' },
        { role: 'tool', toolCallId: 'mismatch' },
        { role: 'tool', toolCallId: 'other' },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              content: '<attachment name="cliproxy.log">\none\ntwo\n\n</attachment>',
            },
            { type: 'image', source: { value: Buffer.from(pngBytes).toString('base64') } },
          ],
        },
      ]);
      expect(yield* store.ownerMessages('t1')).toHaveLength(2);
      expect(yield* store.threadMessages('t1')).toHaveLength(8);
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r2' });
      yield* turn({ inputId: 'i3', runId: 'r3', text: 'Next.', attachments: [] });
      const later = JSON.stringify(yield* threadModelMessages('t1'));
      expect(later).not.toContain(Buffer.from(pngBytes).toString('base64'));
      expect(later).not.toContain(String.raw`one\ntwo`);
    }),
  );
});
