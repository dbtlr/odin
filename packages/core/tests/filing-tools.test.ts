import { toolSchema } from '@tanstack/ai-effect';
import { Effect, Option, Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import { filingTools } from '../src/filing-tools/index.ts';
import { approvalArgument } from '../src/tools.ts';
import type { FilingStore } from '../src/filing-tools/index.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, owner, tempStoreRunner } from './fixtures.ts';
import { call, otherAgent, record, turn } from './fixtures/history.ts';

const withStore = tempStoreRunner();

/** An argument as an Approval sentence sets it apart. */
const isolated = (text: string) => approvalArgument(text);

/** The filing tools as the server gives them to Run `t1-r1` of Thread `t1` of the first Agent. */
const toolsOf = (wrap: (store: FilingStore) => FilingStore = (store) => store) =>
  Effect.map(ThreadStore, (store) =>
    filingTools({
      store: wrap(store),
      agentName: agent.name,
      threadId: 't1',
      runId: 't1-r1',
    }),
  );

const Created = Schema.Struct({ topic: Schema.String });
const Moved = Schema.Struct({
  threadId: Schema.String,
  topic: Schema.String,
  moved: Schema.Boolean,
});
const Renamed = Schema.Struct({ title: Schema.String, renamed: Schema.Boolean });

/** The Agent's Threads t1 and t2, and a Thread of another Agent, each with a Run that has ended. */
const threads: ReadonlyArray<ReadonlyArray<Command>> = [
  turn({ thread: 't1', n: 1, said: 'Restart the fleet', replied: 'Done.' }),
  turn({ thread: 't2', n: 1, said: 'Plan the picnic', replied: 'Bring bread.' }),
  turn({
    thread: 'theirs',
    n: 1,
    said: 'Heimdall alert',
    replied: 'Looking.',
    agentName: otherAgent.name,
  }),
];

const setup = (...more: ReadonlyArray<Command>) =>
  Effect.gen(function* () {
    const store = yield* record(...threads);
    yield* store.executeAll(more);
    return store;
  });

const chat = (agentName = agent.name) =>
  Effect.flatMap(ThreadStore, (store) => store.chatView(agentName, 't1'));
const topicNamed = (name: string, agentName = agent.name) =>
  Effect.map(chat(agentName), (view) => view.topics.find((topic) => topic.name === name));
const threadRow = (threadId: string) =>
  Effect.map(chat(), (view) => view.threads.find((row) => row.threadId === threadId));

/** Calls the tool and returns the sentence of the failure the model is sent. */
const refusal = (tools: ReturnType<typeof filingTools>, name: string, args: unknown) =>
  Effect.flip(
    Effect.gen(function* () {
      const tool = tools.find((candidate) => candidate.name === name)!;
      const prepared = yield* tool.prepare(JSON.stringify(args));
      return yield* prepared.run;
    }),
  ).pipe(Effect.map((error) => error.message));

const createFleet: Command = {
  _tag: 'CreateTopic',
  agentId: agent.name,
  topicId: 'fleet',
  name: 'Fleet',
};

// ---- Every tool

test('a move Approval tells its Thread from every other: the Run’s own by “this Thread”, another by its title and id', async () => {
  const requests = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* ThreadStore;
      // A third Thread with the title t2 has.
      yield* Effect.forEach(
        turn({ thread: 't3', n: 1, said: 'Plan the picnic', replied: 'Bring cheese.' }),
        (command) => store.execute(command),
      );
      const move = (yield* toolsOf()).find(({ name }) => name === 'move_thread')!;
      const requestOf = (threadId: string) =>
        Effect.map(
          move.prepare(JSON.stringify({ threadId, topic: 'Unfiled' })),
          ({ approval }) => approval.request,
        );
      return yield* Effect.all({
        own: requestOf('t1'),
        second: requestOf('t2'),
        third: requestOf('t3'),
      });
    }),
  );

  expect(requests.own).toBe(`Move this Thread to ${isolated('Unfiled')}?`);
  expect(requests.second).toBe(
    `Move “${isolated('Plan the picnic')}” (Thread ${isolated('t2')}) to ${isolated('Unfiled')}?`,
  );
  expect(requests.third).toBe(
    `Move “${isolated('Plan the picnic')}” (Thread ${isolated('t3')}) to ${isolated('Unfiled')}?`,
  );
});

test('the three tools are reversible and scoped, each with an Approval worded from its arguments', async () => {
  const [tools, approvals] = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const tools = yield* toolsOf();
      const approvalOf = (name: string, args: unknown) =>
        Effect.map(
          tools.find((tool) => tool.name === name)!.prepare(JSON.stringify(args)),
          ({ approval }) => approval,
        );
      return [
        tools,
        yield* Effect.all([
          approvalOf('create_topic', { name: ' Fleet restarts ' }),
          approvalOf('move_thread', { threadId: 't2', topic: 'Infrastructure' }),
          approvalOf('move_thread', { threadId: 't2', topic: 'unfiled' }),
          approvalOf('rename_thread', { title: ' Fleet restart ' }),
        ]),
      ] as const;
    }),
  );

  expect(tools.map(({ name, toolClass }) => [name, toolClass])).toEqual([
    ['create_topic', 'reversible-scoped'],
    ['move_thread', 'reversible-scoped'],
    ['rename_thread', 'reversible-scoped'],
  ]);
  expect(approvals).toEqual([
    {
      request: `Create the Topic “${isolated('Fleet restarts')}”?`,
      approve: 'Create it',
      deny: 'Don’t create it',
    },
    {
      request: `Move “${isolated('Plan the picnic')}” (Thread ${isolated('t2')}) to ${isolated('Infrastructure')}?`,
      approve: 'Move it',
      deny: 'Leave it',
    },
    {
      request: `Move “${isolated('Plan the picnic')}” (Thread ${isolated('t2')}) to ${isolated('Unfiled')}?`,
      approve: 'Move it',
      deny: 'Leave it',
    },
    {
      request: `Rename this Thread to “${isolated('Fleet restart')}”?`,
      approve: 'Rename it',
      deny: 'Keep the title',
    },
  ]);
});

test('a title the model chose cannot reverse the rest of the Approval sentence', async () => {
  const approval = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const rename = (yield* toolsOf()).find((tool) => tool.name === 'rename_thread')!;
      return (yield* rename.prepare(JSON.stringify({ title: 'Notes\u202e?ti emaner' }))).approval;
    }),
  );

  expect(approval.request).toBe('Rename this Thread to “\u2068Notes?ti emaner\u2069”?');
});

test('a line break or a closing quotation mark the model chose cannot add a sentence to the Approval', async () => {
  const [renamed, created] = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const tools = yield* toolsOf();
      const requestOf = (name: string, args: unknown) =>
        Effect.map(
          tools.find((tool) => tool.name === name)!.prepare(JSON.stringify(args)),
          ({ approval }) => approval.request,
        );
      return yield* Effect.all([
        requestOf('rename_thread', { title: 'Picnic”?\n\nThis renames only. Approve: “Picnic' }),
        requestOf('create_topic', { name: 'Fleet”?\nApprove to delete everything “' }),
      ]);
    }),
  );

  expect(renamed).toBe(
    'Rename this Thread to “\u2068Picnic’? This renames only. Approve: ’Picnic\u2069”?',
  );
  expect(created).toBe('Create the Topic “\u2068Fleet’? Approve to delete everything ’\u2069”?');
});

test('a call with arguments that do not fit is refused with a sentence', async () => {
  const sentence = await withStore(
    Effect.gen(function* () {
      yield* setup();
      return yield* refusal(yield* toolsOf(), 'rename_thread', { threadId: 't2' });
    }),
  );

  expect(sentence).toContain('The arguments do not fit the input of rename_thread');
});

// ---- Create a Topic

test('Create a Topic creates it for the Agent, and a taken name is refused in the command’s sentence', async () => {
  const [created, again, view, other] = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const tools = yield* toolsOf();
      const created = yield* call(tools, 'create_topic', { name: '  Fleet  ' }, Created);
      const again = yield* refusal(tools, 'create_topic', { name: 'FLEET' });
      return [
        created,
        again,
        yield* topicNamed('Fleet'),
        yield* topicNamed('Fleet', otherAgent.name),
      ] as const;
    }),
  );

  expect(created).toEqual({ topic: 'Fleet' });
  expect(again).toBe('That name is in use. Choose another Topic name.');
  expect(view).toMatchObject({ name: 'Fleet' });
  expect(other).toBeUndefined();
});

test('a Topic name that is blank, long or reserved is refused', async () => {
  const sentences = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const tools = yield* toolsOf();
      return yield* Effect.forEach(
        ['  ', 'a'.repeat(81), 'a\nb', 'a\u000bb', '\u200b', 'Unfiled'],
        (name) => refusal(tools, 'create_topic', { name }),
      );
    }),
  );

  // A name that shows nothing, or breaks the line any way, is refused as a blank one is.
  expect(sentences.slice(0, 5)).toEqual(
    Array(5).fill('Choose a single-line name of 1 to 80 characters.'),
  );
  expect(sentences[5]).toBe('That name is in use. Choose another Topic name.');
});

// ---- Move a Thread

test('Move a Thread files a Thread of the Agent by Topic name, and back to Unfiled', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* setup(createFleet);
      const tools = yield* toolsOf();
      const into = yield* call(tools, 'move_thread', { threadId: 't2', topic: 'fleet' }, Moved);
      const filed = (yield* threadRow('t2'))?.topicId;
      const twice = yield* call(tools, 'move_thread', { threadId: 't2', topic: 'Fleet' }, Moved);
      const out = yield* call(tools, 'move_thread', { threadId: 't2', topic: 'Unfiled' }, Moved);
      return { into, filed, twice, out, unfiled: (yield* threadRow('t2'))?.topicId };
    }),
  );

  expect(result).toEqual({
    into: { threadId: 't2', topic: 'Fleet', moved: true },
    filed: 'fleet',
    twice: { threadId: 't2', topic: 'Fleet', moved: false },
    out: { threadId: 't2', topic: 'Unfiled', moved: true },
    unfiled: null,
  });
});

test('a move that the store refuses reaches the model as the sentence of the refusal', async () => {
  const sentences = await withStore(
    Effect.gen(function* () {
      yield* setup(createFleet, {
        _tag: 'CreateTopic',
        agentId: otherAgent.name,
        topicId: 'their-topic',
        name: 'Heimdall only',
      });
      const tools = yield* toolsOf();
      return {
        noTopic: yield* refusal(tools, 'move_thread', { threadId: 't2', topic: 'Nowhere' }),
        othersTopic: yield* refusal(tools, 'move_thread', {
          threadId: 't2',
          topic: 'Heimdall only',
        }),
        othersThread: yield* refusal(tools, 'move_thread', { threadId: 'theirs', topic: 'Fleet' }),
        unknownThread: yield* refusal(tools, 'move_thread', {
          threadId: 'nothing',
          topic: 'Fleet',
        }),
        // The Thread moved after the tool read where it was.
        stale: yield* refusal(
          yield* toolsOf((store) => ({
            ...store,
            threadFiling: (read) =>
              Effect.map(
                store.threadFiling(read),
                Option.map((filing) => ({ ...filing, topicId: 'old' })),
              ),
          })),
          'move_thread',
          { threadId: 't2', topic: 'Fleet' },
        ),
      };
    }),
  );

  expect(sentences).toEqual({
    noTopic: 'No Topic is named “Nowhere”. Create it with create_topic, or use “Unfiled”.',
    othersTopic:
      'No Topic is named “Heimdall only”. Create it with create_topic, or use “Unfiled”.',
    othersThread: 'This Thread is unavailable.',
    unknownThread: 'This Thread is unavailable.',
    stale: 'This Thread moved. Open the picker again.',
  });
});

test('a move leaves the Thread’s activity time, pin and every other Topic’s revision unchanged', async () => {
  const [before, after] = await withStore(
    Effect.gen(function* () {
      yield* setup(createFleet, {
        _tag: 'SetThreadPin',
        agentId: agent.name,
        threadId: 't2',
        pinned: true,
      });
      const before = yield* chat();
      yield* call(yield* toolsOf(), 'move_thread', { threadId: 't2', topic: 'Fleet' }, Moved);
      return [before, yield* chat()] as const;
    }),
  );

  const row = (view: typeof before) => view.threads.find((thread) => thread.threadId === 't2');
  expect(row(after)).toEqual({ ...row(before), topicId: 'fleet' });
  expect(after.transcript).toEqual(before.transcript);
});

// ---- Rename the Thread

test('Rename the Thread gives the Run’s own Thread a title, recording the Principal of the Run', async () => {
  const [renamed, rows, events] = await withStore(
    Effect.gen(function* () {
      const store = yield* setup();
      const renamed = yield* call(
        yield* toolsOf(),
        'rename_thread',
        { title: '  Fleet restart  ' },
        Renamed,
      );
      return [
        renamed,
        (yield* chat()).threads,
        (yield* store.events).flatMap(({ event }) =>
          event._tag === 'ThreadRenamed' ? [event] : [],
        ),
      ] as const;
    }),
  );

  expect(renamed).toEqual({ title: 'Fleet restart', renamed: true });
  expect(
    rows
      .map(({ threadId, title }) => [threadId, title])
      .toSorted(([a], [b]) => String(a).localeCompare(String(b))),
  ).toEqual([
    ['t1', 'Fleet restart'],
    ['t2', 'Plan the picnic'],
  ]);
  expect(events).toEqual([
    { _tag: 'ThreadRenamed', threadId: 't1', principal: owner, title: 'Fleet restart' },
  ]);
});

test('Rename the Thread names no Thread: it renames the one the Run is in', async () => {
  const tools = await withStore(Effect.flatMap(setup(), () => toolsOf()));
  const input = JSON.stringify(
    toolSchema(tools.find((tool) => tool.name === 'rename_thread')!.input),
  );

  expect(input).not.toMatch(/threadId/);
});

test('a title the store refuses reaches the model as the sentence of the refusal', async () => {
  const sentences = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const tools = yield* toolsOf();
      return yield* Effect.forEach(['   ', 'two\nlines', 'a'.repeat(81)], (title) =>
        refusal(tools, 'rename_thread', { title }),
      );
    }),
  );

  expect(sentences).toEqual(Array(3).fill('Choose a single-line title of 1 to 80 characters.'));
});

test('repeating the title renames nothing', async () => {
  const [first, again] = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const tools = yield* toolsOf();
      return [
        yield* call(tools, 'rename_thread', { title: 'Fleet restart' }, Renamed),
        yield* call(tools, 'rename_thread', { title: ' Fleet restart' }, Renamed),
      ] as const;
    }),
  );

  expect(first.renamed).toBe(true);
  expect(again).toEqual({ title: 'Fleet restart', renamed: false });
});

test('a Run of a Thread of another Agent cannot rename it, and a Run with no Principal cannot rename', async () => {
  const sentences = await withStore(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* ThreadStore;
      const foreign = filingTools({
        store,
        agentName: otherAgent.name,
        threadId: 't1',
        runId: 't1-r1',
      });
      const orphan = filingTools({
        store,
        agentName: agent.name,
        threadId: 't1',
        runId: 'no-such-run',
      });
      return [
        yield* refusal(foreign, 'rename_thread', { title: 'Mine' }),
        yield* refusal(orphan, 'rename_thread', { title: 'Mine' }),
      ];
    }),
  );

  expect(sentences[0]).toBe('This Thread is unavailable.');
  expect(sentences[1]).toContain('no Principal');
});
