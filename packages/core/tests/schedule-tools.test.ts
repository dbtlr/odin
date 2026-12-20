// The Agent's Schedule tools in owner chat, through the tool loop under the
// default Policy: a request that adds no permission takes effect
// at once; one that adds any asks the owner once, for all of them, before
// anything exists or changes; a proposal grants nothing by itself.
import { Effect, Option, Stream } from 'effect';
import type { Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import { defaultPolicy, policyInForce, readPolicy } from '../src/policy.ts';
import { startRun } from '../src/run.ts';
import { editManagedSchedule } from '../src/schedules/manage.ts';
import { scheduleGuidance, scheduleTools } from '../src/schedules/tools.ts';
import { answerApproval } from '../src/thread-store/approvals.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { toolRegistry } from '../src/tools.ts';
import { agent, inForce, modelSelection, owner, tempStoreRunner, toolCallIds } from './fixtures.ts';
import { underPolicy } from './fixtures/test-tools.ts';
import { scriptedCompletions } from './fixtures/chat-completions.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';
import { at, countingTool, setTime, testScheduler } from './fixtures/scheduler.ts';

const withStore = tempStoreRunner();

const catalog = [
  { name: 'fleet_disk_usage', title: 'Check disk usage', version: '3', connection: 'fleet' },
  { name: 'fleet_list_hosts', connection: 'fleet' },
  { name: 'reader_list_saved', title: 'List saved articles', connection: 'reader' },
  // A second Connection of the same server, whose tool has the same title.
  { name: 'archive_list_saved', title: 'List saved articles', connection: 'archive' },
];

let ids = 0;
const toolsFor = (store: typeof ThreadStore.Service) =>
  toolRegistry(
    scheduleTools({
      store,
      agentName: 'Odin',
      displayName: 'Odin',
      threadId: 't1',
      catalog: Effect.succeed(catalog),
      newId: () => {
        ids += 1;
        return `s${ids}`;
      },
    }),
  );

/** Records Run `runId` of Input `inputId` in Thread t1 through the tool loop, from `step`. */
function loop(
  runId: string,
  responses: ReadonlyArray<ScriptedReply>,
  step = 1,
  policy = defaultPolicy,
) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const tools = toolsFor(store);
    const model = scriptedCompletions(responses);
    let approvals = 0;
    yield* Stream.runDrain(
      underPolicy(
        policy,
        recordRun({
          runId,
          threadId: 't1',
          step,
          model: modelSelection,
          tools,
          newToolCallId: toolCallIds(),
          newApprovalId: () => {
            approvals += 1;
            return `${runId}-approval-${approvals}`;
          },
          chunks: (wrapFetch) =>
            Stream.unwrap(
              Effect.map(threadModelMessages('t1'), (messages) =>
                startRun({
                  agent,
                  adapter: model.adapter,
                  messages,
                  threadId: 't1',
                  runId,
                  tools,
                  wrapFetch: model.wrapFetch(wrapFetch),
                }),
              ),
            ),
        }),
      ),
    );
  });
}

/** The owner asks in Thread t1, and the Agent's reply calls `name` with `args`. */
function ask(runId: string, name: string, args: unknown, policy = defaultPolicy) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.executeAll([
      { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' },
      {
        _tag: 'ReceiveInput',
        threadId: 't1',
        inputId: `${runId}-input`,
        principal: owner,
        input: { kind: 'chat', text: 'Please set that up.' },
      },
      { _tag: 'StartRun', threadId: 't1', runId, inputId: `${runId}-input`, inForce },
    ]);
    yield* loop(
      runId,
      [
        { toolCalls: [{ id: `${runId}-call`, name, arguments: JSON.stringify(args) }] },
        { text: 'Done.' },
      ],
      1,
      policy,
    );
  });
}

/** The owner's answer to the Run's one Approval, and the rest of the Run. */
function answer(runId: string, given: 'approved' | 'declined', policy = defaultPolicy) {
  return Effect.gen(function* () {
    const continued = yield* answerApproval({
      approvalId: `${runId}-approval-1`,
      answer: given,
      principal: owner,
      inForce,
      newLiveOutputId: () => `${runId}-o2`,
    });
    yield* loop(runId, [{ text: 'Noted.' }], Option.getOrThrow(continued).step + 1, policy);
  });
}

const results = (runId: string) =>
  Effect.flatMap(ThreadStore, (store) =>
    Effect.map(store.runToolCalls(runId), (calls) =>
      calls.map(({ name, outcome, content }) => ({ name, outcome, content })),
    ),
  );
const approvalsOf = Effect.flatMap(ThreadStore, (store) => store.approvals('t1'));
const schedules = Effect.flatMap(ThreadStore, (store) => store.schedules('Odin'));

const stretch = {
  name: 'Stretch reminder',
  instructions: 'Remind me to stretch.',
  rule: {
    kind: 'calendar',
    timeZone: 'Europe/Berlin',
    at: ['15:00'],
    on: { kind: 'weekdays', days: [1, 2, 3, 4, 5] },
  },
  work: { kind: 'agent' },
};

test('a fully specified request that adds no permission starts at once, with every default', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', stretch);
        return {
          approvals: yield* approvalsOf,
          schedules: yield* schedules,
          calls: yield* results('r1'),
        };
      }),
    ),
  );
  expect(done.approvals).toEqual([]);
  expect(done.calls[0]?.outcome).toBe('returned');
  expect(done.schedules).toEqual([
    expect.objectContaining({
      id: 's1',
      status: 'active',
      approval: null,
      definition: expect.objectContaining({
        name: 'Stretch reminder',
        reporting: 'every-result',
        maxActive: 1,
        missed: 'latest',
        destination: 's2',
        access: { tools: [], history: false, memory: false, ownExecutions: false },
      }),
    }),
  ]);
});

const backup = {
  name: 'Backup comparison',
  instructions: 'Compare this week’s backups with the last report.',
  rule: {
    kind: 'calendar',
    timeZone: 'Europe/Berlin',
    at: ['16:00'],
    on: { kind: 'weekdays', days: [5] },
  },
  work: { kind: 'agent' },
  access: { tools: ['reader_list_saved'], ownExecutions: true },
};

test('a proposal with several permissions asks once, grants nothing while it waits, even past a due time, and a decline leaves nothing', async () => {
  ids = 0;
  const { scheduler } = testScheduler();
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', backup);
        const waiting = { approvals: yield* approvalsOf, schedules: yield* schedules };
        yield* setTime('2027-01-08T16:30:00.000Z');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        const afterDue = yield* store.schedules('Odin');
        yield* answer('r1', 'declined');
        return { waiting, afterDue, declined: yield* schedules, calls: yield* results('r1') };
      }),
    ),
  );
  expect(done.waiting.approvals).toHaveLength(1);
  expect(done.waiting.approvals[0]).toMatchObject({
    toolName: 'create_schedule',
    why: { source: 'owner-choice', choice: 'schedule' },
    text: { approve: 'Approve and start', deny: 'Decline' },
  });
  expect(done.waiting.approvals[0]?.text.request).toContain(
    'Start “\u2068Backup comparison\u2069” with these permissions?',
  );
  expect(done.waiting.schedules).toEqual([]);
  expect(done.afterDue).toEqual([]);
  expect(done.declined).toEqual([]);
  expect(done.calls[0]?.outcome).toBe('refused');
});

test.each([
  ['the default Policy', defaultPolicy],
  [
    'an explicit ask',
    policyInForce(readPolicy({ rules: [{ tool: 'create_schedule', outcome: 'ask' }] })),
  ],
  [
    'an unreadable rule',
    policyInForce(readPolicy({ rules: [{ toolClass: 'nonsense', outcome: 'deny' }] })),
  ],
] as const)('one Approval grants the proposed scope under %s', async (_, policy) => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', backup, policy);
        const store = yield* ThreadStore;
        const view = yield* store.chatView('Odin', 't1');
        yield* answer('r1', 'approved', policy);
        return { slips: view.transcript[0]?.approvals, schedules: yield* schedules };
      }),
    ),
  );
  expect(done.slips).toHaveLength(1);
  expect(done.slips?.[0]?.proposal?.scope.access).toMatchObject(backup.access);
  expect(done.schedules).toEqual([
    expect.objectContaining({
      status: 'active',
      definition: expect.objectContaining({
        access: {
          tools: ['reader_list_saved'],
          history: false,
          memory: false,
          ownExecutions: true,
        },
      }),
    }),
  ]);
});

const diskAction = {
  name: 'Disk check',
  rule: { kind: 'interval', minutes: 60 },
  work: {
    kind: 'action',
    action: { tool: 'fleet_disk_usage', arguments: { volume: 'cache' } },
    report: 'direct',
  },
  reporting: 'findings-and-failures',
  approveAction: true,
};

test('naming a fixed action asks the owner, even a read, and the approved action is the scheduler’s alone', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', {
          ...diskAction,
          work: { ...diskAction.work, action: { tool: 'fleet_list_hosts', arguments: {} } },
          approveAction: false,
        });
        const asked = yield* approvalsOf;
        yield* answer('r1', 'approved');
        return { asked, schedules: yield* schedules };
      }),
    ),
  );
  expect(done.asked).toHaveLength(1);
  expect(done.schedules[0]?.definition.access.tools).toEqual([]);
  expect(done.schedules[0]?.approval).toBeNull();
});

test('an approved action at creation records its exact tool, arguments and version', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', diskAction);
        const asked = yield* approvalsOf;
        yield* answer('r1', 'approved');
        return { asked, schedules: yield* schedules };
      }),
    ),
  );
  expect(done.asked[0]?.text.request).toContain(
    'Start “\u2068Disk check\u2069” and run “\u2068Check disk usage\u2069” every hour? The scheduler will run this action once per firing and post findings and failures to a Thread of its own.',
  );
  expect(done.schedules[0]?.approval).toEqual({
    tool: 'fleet_disk_usage',
    arguments: { volume: 'cache' },
    version: '3',
  });
});

test('an unversioned tool cannot be approved in advance, through the tools as through the UI', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', {
          ...diskAction,
          work: { ...diskAction.work, action: { tool: 'fleet_list_hosts', arguments: {} } },
        });
        return {
          calls: yield* results('r1'),
          schedules: yield* schedules,
          asked: yield* approvalsOf,
        };
      }),
    ),
  );
  expect(done.asked).toEqual([]);
  expect(done.schedules).toEqual([]);
  expect(done.calls[0]).toMatchObject({ outcome: 'failed' });
  expect(done.calls[0]?.content).toContain('enforces no version');
});

test('a script Odin cannot provision is explained and no Schedule is made', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', {
          ...diskAction,
          work: { ...diskAction.work, action: { tool: 'fleet_rotate_logs', arguments: {} } },
        });
        return { calls: yield* results('r1'), schedules: yield* schedules };
      }),
    ),
  );
  expect(done.schedules).toEqual([]);
  expect(done.calls[0]?.content).toContain('Odin can’t install or register a script yet');
});

/** Creates the approved disk check through the tools, then asks for `edit`. */
const approvedThenEdit = (edit: Readonly<Record<string, Schema.Json>>) =>
  Effect.gen(function* () {
    yield* ask('r1', 'create_schedule', diskAction);
    yield* answer('r1', 'approved');
    const created = (yield* schedules)[0];
    yield* ask('r2', 'edit_schedule', { scheduleId: created.id, ...edit });
    return created;
  });

test('changing timing, the active limit and missed firings applies at once and keeps the approval', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const created = yield* approvedThenEdit({
          rule: { kind: 'interval', minutes: 30 },
          maxActive: 3,
          missed: 'replay',
          reporting: 'every-result',
        });
        return { created, asked: yield* approvalsOf, after: (yield* schedules)[0] };
      }),
    ),
  );
  expect(done.asked).toHaveLength(1);
  expect(done.after.definition).toMatchObject({
    maxActive: 3,
    missed: 'replay',
    reporting: 'every-result',
  });
  expect(done.after.definition.rule).toMatchObject({ kind: 'interval', minutes: 30 });
  expect(done.after.approval).toEqual(done.created.approval);
});

test('changing the action’s arguments with a fresh approval asks again; without one the approval is dropped, never widened', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const created = yield* approvedThenEdit({
          work: {
            ...diskAction.work,
            action: { tool: 'fleet_disk_usage', arguments: { volume: 'data' } },
          },
          approveAction: true,
        });
        const waitingFor = (yield* approvalsOf).length;
        const whileWaiting = (yield* schedules)[0];
        yield* answer('r2', 'approved');
        return { created, waitingFor, whileWaiting, after: (yield* schedules)[0] };
      }),
    ),
  );
  expect(done.waitingFor).toBe(2);
  expect(done.whileWaiting.definition.work).toEqual(done.created.definition.work);
  expect(done.after.approval).toEqual({
    tool: 'fleet_disk_usage',
    arguments: { volume: 'data' },
    version: '3',
  });
});

test('an approved edit whose Schedule changed while it waited changes nothing', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        // A direct report gives the Agent nothing, so the grant needs Agent reporting.
        const created = yield* approvedThenEdit({
          work: { ...diskAction.work, report: 'agent' },
          access: { tools: ['reader_list_saved'] },
        });
        // The owner edits it in the UI while the Approval waits.
        yield* editManagedSchedule({
          scheduleId: created.id,
          definition: { ...created.definition, maxActive: 2 },
          approval: created.approval,
        });
        yield* answer('r2', 'approved');
        return { after: (yield* schedules)[0], calls: yield* results('r2') };
      }),
    ),
  );
  expect(done.after.definition.access.tools).toEqual([]);
  expect(done.after.definition.maxActive).toBe(2);
  expect(done.calls[0]?.content).toContain('changed while the call waited');
});

test('a direct report keeps no Agent grants, so reporting through the Agent again asks for each', async () => {
  ids = 0;
  const grants = { tools: ['reader_list_saved'], history: true, memory: true, ownExecutions: true };
  const none = { tools: [], history: false, memory: false, ownExecutions: false };
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', {
          ...diskAction,
          work: { ...diskAction.work, report: 'agent' },
          access: grants,
        });
        yield* answer('r1', 'approved');
        const created = (yield* schedules)[0];
        // Asked to report directly, even naming the grants, it keeps none of them.
        yield* ask('r2', 'edit_schedule', {
          scheduleId: created.id,
          work: diskAction.work,
          access: grants,
        });
        const direct = (yield* schedules)[0];
        const askedForDirect = (yield* approvalsOf).length;
        yield* ask('r3', 'edit_schedule', {
          scheduleId: created.id,
          work: { ...diskAction.work, report: 'agent' },
          access: grants,
        });
        const whileWaiting = (yield* schedules)[0];
        const askedForAgent = (yield* approvalsOf).length;
        yield* answer('r3', 'approved');
        return {
          created,
          direct,
          askedForDirect,
          whileWaiting,
          askedForAgent,
          after: (yield* schedules)[0],
        };
      }),
    ),
  );
  expect(done.created.definition.access).toEqual(grants);
  expect(done.direct.definition.work).toEqual(diskAction.work);
  expect(done.direct.definition.access).toEqual(none);
  expect(done.askedForDirect).toBe(1);
  expect(done.askedForAgent).toBe(2);
  expect(done.whileWaiting.definition.access).toEqual(none);
  expect(done.after.definition.access).toEqual(grants);
});

test('history and a proposal name a report-only Thread as it appears in chat', async () => {
  ids = 0;
  const { tool } = countingTool('fleet_disk_usage', 'read', () => 'Cache full');
  const { scheduler } = testScheduler({ tools: [tool] });
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* ask('r1', 'create_schedule', diskAction);
        yield* answer('r1', 'approved');
        const threadId = (yield* schedules)[0].definition.destination;
        yield* setTime('2027-01-04T07:00:00.000Z');
        yield* scheduler.tick('Odin');
        yield* ask('r2', 'create_schedule', {
          ...backup,
          destination: { kind: 'thread', threadId },
        });
        const agentName = 'Odin';
        const list = Option.getOrThrow(yield* store.listThreads({ agentName }));
        return {
          row: list.rows.find((row) => row.threadId === threadId),
          history: Option.getOrThrow(yield* store.readThreadHistory({ agentName, threadId })),
          passage: (yield* store.searchHistory({ agentName, query: 'Cache full' })).passages[0],
          request: (yield* approvalsOf).at(-1)?.text.request,
        };
      }),
    ),
  );
  const title = { title: 'Disk check', titleBy: 'schedule' };
  expect(result.row).toMatchObject(title);
  expect(result.history).toMatchObject(title);
  expect(result.passage).toMatchObject(title);
  expect(result.request).toContain('Disk check');
});

test('redirecting to an existing Thread turns history off, keeps memory, and the next firing lands there', async () => {
  ids = 0;
  const { tool } = countingTool('fleet_disk_usage', 'read', () => '/var is 91% full.');
  const { scheduler } = testScheduler({ tools: [tool] });
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const created = yield* approvedThenEdit({
          destination: { kind: 'thread', threadId: 't1' },
        });
        yield* setTime('2027-01-04T07:00:00.000Z');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return {
          created,
          after: (yield* schedules)[0],
          asked: yield* approvalsOf,
          execution: Option.getOrThrow(yield* store.execution('x1')),
        };
      }),
    ),
  );
  expect(done.asked).toHaveLength(1);
  expect(done.after.definition.destination).toBe('t1');
  expect(done.execution).toMatchObject({ destination: 't1' });
});

test('every Schedule tool is offered only in owner chat, and creating teaches deterministic actions', async () => {
  const tools = await withStore(Effect.map(ThreadStore, (store) => toolsFor(store).tools));
  expect(tools.map(({ name, toolClass }) => [name, toolClass])).toEqual([
    ['list_schedules', 'read'],
    ['create_schedule', 'reversible-scoped'],
    ['edit_schedule', 'reversible-scoped'],
    ['pause_schedule', 'reversible-scoped'],
    ['resume_schedule', 'reversible-scoped'],
    ['delete_schedule', 'consequential'],
  ]);
  expect(tools[1]?.description).toContain(scheduleGuidance);
  expect(scheduleGuidance).toContain('a finding to bring to the Thread without acting on it');
});

test('a restart while the proposal waits starts nothing, and the answer after it still decides', async () => {
  ids = 0;
  const { scheduler } = testScheduler();
  await withStore(at('2027-01-04T06:00:00.000Z', ask('r1', 'create_schedule', backup)));
  const afterRestart = await withStore(
    at(
      '2027-01-08T16:30:00.000Z',
      Effect.gen(function* () {
        const started = yield* scheduler.tick('Odin');
        return { started, schedules: yield* schedules, waiting: yield* approvalsOf };
      }),
    ),
  );
  expect(afterRestart.schedules).toEqual([]);
  expect(afterRestart.waiting.map(({ state }) => state.kind)).toEqual(['waiting']);
  const approved = await withStore(
    at('2027-01-08T16:31:00.000Z', Effect.andThen(answer('r1', 'approved'), schedules)),
  );
  expect(approved.map(({ status, cursor }) => [status, cursor])).toEqual([
    ['active', '2027-01-08T16:31:00.000Z'],
  ]);
});

test('a Schedule the Agent created and the owner edited in the UI is one record, across a restart', async () => {
  ids = 0;
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', stretch);
        const created = (yield* schedules)[0];
        yield* editManagedSchedule({
          scheduleId: created.id,
          definition: { ...created.definition, maxActive: 3, reporting: 'findings-and-failures' },
          approval: null,
          revision: created.revision,
        });
      }),
    ),
  );
  const listed = await withStore(
    at(
      '2027-01-04T07:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const list = toolsFor(store).get('list_schedules')!;
        const prepared = yield* list.prepare('{}');
        return yield* prepared.run;
      }),
    ),
  );
  expect(listed).toMatchObject({
    schedules: [{ scheduleId: 's1', maxActive: 3, reporting: 'findings-and-failures' }],
    tools: [
      { name: 'fleet_disk_usage', title: 'Check disk usage', versioned: true },
      { name: 'fleet_list_hosts', versioned: false },
      { name: 'reader_list_saved', title: 'List saved articles', versioned: false },
      { name: 'archive_list_saved', title: 'List saved articles', versioned: false },
    ],
  });
});

test('the owner’s Approval shows the exact action, its version and every grant the check recorded', async () => {
  ids = 0;
  const view = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', diskAction);
        const store = yield* ThreadStore;
        return yield* store.chatView('Odin', 't1');
      }),
    ),
  );
  expect(view.transcript[0]?.approvals?.[0]?.proposal).toEqual({
    revision: null,
    name: 'Disk check',
    scope: {
      action: { tool: 'fleet_disk_usage', arguments: { volume: 'cache' } },
      approval: { tool: 'fleet_disk_usage', arguments: { volume: 'cache' }, version: '3' },
      access: { tools: [], history: false, memory: false, ownExecutions: false },
      destination: 'new',
    },
    added: [
      {
        kind: 'action',
        action: { tool: 'fleet_disk_usage', arguments: { volume: 'cache' } },
        approval: { tool: 'fleet_disk_usage', arguments: { volume: 'cache' }, version: '3' },
      },
    ],
    titles: { fleet_disk_usage: 'Check disk usage' },
  });
});

test('a proposal records the exact tool it grants when another Connection’s tool shares its title, and approving grants that one', async () => {
  ids = 0;
  const done = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* ask('r1', 'create_schedule', {
          ...backup,
          access: { tools: ['archive_list_saved'], ownExecutions: true },
        });
        const store = yield* ThreadStore;
        const view = yield* store.chatView('Odin', 't1');
        yield* answer('r1', 'approved');
        return {
          proposal: view.transcript[0]?.approvals?.[0]?.proposal,
          schedules: yield* schedules,
        };
      }),
    ),
  );
  expect(done.proposal?.scope.access.tools).toEqual(['archive_list_saved']);
  expect(done.proposal?.titles).toEqual({ archive_list_saved: 'List saved articles' });
  expect(done.schedules[0]?.definition.access.tools).toEqual(['archive_list_saved']);
});
