// A Schedule that starts the Agent, or has it interpret its fixed action:
// what the scheduled Agent's Context holds under each opt-in,
// which tools it is offered and may call, and what reaches the destination.
import { Effect, Option, Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import { createSchedule, editSchedule, grantAdvanceApproval } from '../src/schedules/operations.ts';
import type { ScheduleAccess, ScheduleDefinition } from '../src/schedules/model.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { policyInForce, readPolicy } from '../src/policy.ts';
import { judgeAnswer, standInJudge } from './fixtures/stand-in-judge.ts';
import { ToolError } from '../src/tools.ts';
import type { OdinTool } from '../src/tools.ts';
import { agent, inForce, tempStoreRunner } from './fixtures.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';
import { at, countingTool, readBack, setTime, testScheduler } from './fixtures/scheduler.ts';

const withStore = tempStoreRunner();

/** A recorded request: its messages' roles and text, and the names of the tools offered. */
const Request = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      role: Schema.String,
      content: Schema.optional(Schema.NullOr(Schema.Unknown)),
    }),
  ),
  tools: Schema.optional(
    Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) })),
  ),
});
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(Request));

/** What each reply Model call of execution `executionId` was sent: all its text, and the tools offered. */
const contextsOf = (executionId: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const calls = (yield* store.modelCalls(executionId)).filter(
      ({ purpose }) => purpose === 'reply',
    );
    return yield* Effect.forEach(calls, (call) =>
      Effect.map(store.contextRequest(call.id), (body) => {
        const request = decodeRequest(Option.getOrThrow(body));
        return {
          text: JSON.stringify(request.messages),
          tools: (request.tools ?? []).map(({ function: { name } }) => name),
        };
      }),
    );
  });

const brief = (access: Partial<ScheduleAccess> = {}): Omit<ScheduleDefinition, 'destination'> => ({
  name: 'Morning brief',
  instructions: 'Write the morning brief from the disk usage.',
  rule: { kind: 'calendar', timeZone: 'Europe/Berlin', at: ['07:00'], on: { kind: 'daily' } },
  work: { kind: 'agent' },
  reporting: 'every-result',
  maxActive: 1,
  missed: 'latest',
  access: { tools: [], history: false, memory: false, ownExecutions: false, ...access },
});

/** The owner's conversation t1, with a finished exchange the scheduled Agent must not see unasked. */
const ownerConversation = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.executeAll([
    { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' },
    {
      _tag: 'ReceiveInput',
      threadId: 't1',
      inputId: 'i0',
      principal: { kind: 'owner' },
      input: { kind: 'chat', text: 'The vault code is HUNTER2.' },
    },
    { _tag: 'StartRun', threadId: 't1', runId: 'r0', inputId: 'i0', inForce },
    {
      _tag: 'RecordAssistantMessage',
      runId: 'r0',
      step: 1,
      modelCallId: 'c0',
      messageId: 'm0',
      text: 'Noted the vault code.',
    },
    { _tag: 'CompleteRun', runId: 'r0' },
  ]);
});

const df = () => countingTool('fleet_df', 'read', () => '/var is 91% full.');

const memory = {
  recall: Effect.succeed('Owner brief: prefers short reports. MEMORY-BRIEF'),
  tools: [countingTool('memory_search', 'read', () => 'memory result').tool],
};

/** Fires the brief Schedule at 07:00 Berlin on 2027-01-04 with `replies`, `tools` available. */
function fire({
  access,
  replies,
  tools,
}: {
  readonly access?: Partial<ScheduleAccess>;
  readonly replies: ReadonlyArray<ScriptedReply>;
  readonly tools: ReadonlyArray<OdinTool>;
}) {
  const { scheduler } = testScheduler({ tools, replies, memory });
  return at(
    '2027-01-04T05:00:00.000Z',
    Effect.gen(function* () {
      yield* ownerConversation;
      yield* createSchedule({
        scheduleId: 'brief',
        agentName: 'Odin',
        definition: { ...brief(access), destination: { kind: 'thread', threadId: 't1' } },
      });
      yield* setTime('2027-01-04T06:00:00.000Z');
      yield* scheduler.tick('Odin');
      return { contexts: yield* contextsOf('x1'), ...(yield* readBack('x1', 't1')) };
    }),
  );
}

test.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const)(
  'history %s and memory %s decide what the scheduled Agent is sent and offered',
  async (history, withMemory) => {
    const { tool } = df();
    const result = await withStore(
      fire({
        access: { history, memory: withMemory, tools: ['fleet_df'] },
        replies: [{ text: 'Brief: /var needs attention.' }],
        tools: [tool, countingTool('fleet_other', 'read').tool],
      }),
    );
    const [context] = result.contexts;
    expect(context?.text.includes('HUNTER2')).toBe(history);
    expect(context?.text.includes('MEMORY-BRIEF')).toBe(withMemory);
    expect(context?.text).toContain('Write the morning brief from the disk usage.');
    expect(context?.tools).toEqual(withMemory ? ['fleet_df', 'memory_search'] : ['fleet_df']);
    expect(result.reports.map(({ text, report }) => [text, report?.author])).toEqual([
      ['Brief: /var needs attention.', 'agent'],
    ]);
  },
);

test('the scheduled Agent calls only granted tools, under the Schedule’s own Principal and Policy', async () => {
  const granted = df();
  const other = countingTool('fleet_other', 'read');
  const restart = countingTool('fleet_restart', 'consequential');
  const result = await withStore(
    Effect.gen(function* () {
      const fired = yield* fire({
        access: { tools: ['fleet_df', 'fleet_restart'] },
        replies: [
          {
            toolCalls: [
              { id: 'p1', name: 'fleet_df', arguments: '{}' },
              { id: 'p2', name: 'fleet_other', arguments: '{}' },
              { id: 'p3', name: 'fleet_restart', arguments: '{"host":"valhalla"}' },
            ],
          },
        ],
        tools: [granted.tool, other.tool, restart.tool],
      });
      const store = yield* ThreadStore;
      return {
        ...fired,
        calls: yield* store.runToolCalls('x1'),
        approvals: yield* store.approvals('x1'),
        run: yield* store.run('x1'),
        principal: yield* store.runPrincipal('x1'),
      };
    }),
  );
  expect(granted.calls).toHaveLength(1);
  expect(other.calls).toEqual([]);
  expect(restart.calls).toEqual([]);
  expect(result.calls.map(({ name, outcome, decision }) => [name, outcome, decision])).toEqual([
    ['fleet_df', 'returned', 'allow'],
    ['fleet_other', 'failed', null],
    ['fleet_restart', null, 'ask'],
  ]);
  expect(result.approvals).toMatchObject([
    {
      toolName: 'fleet_restart',
      why: { rule: { source: 'default', row: 'schedule-consequential' } },
    },
  ]);
  expect(Option.getOrThrow(result.run).status).toBe('waiting');
  expect(result.principal).toEqual(Option.some({ kind: 'schedule', scheduleId: 'brief' }));
  // A waiting execution is private: the owner's conversation gets no report yet.
  expect(result.reports).toEqual([]);
});

test('a grant revoked during the Model call stops the offered tool before invocation', async () => {
  const { tool, calls } = df();
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      let revoked = false;
      const fired = yield* fire({
        access: { tools: [tool.name] },
        tools: [tool],
        replies: [
          { toolCalls: [{ id: 'p1', name: tool.name, arguments: '{}' }] },
          { text: 'The tool is no longer available.' },
        ],
      }).pipe(
        Effect.provideService(ThreadStore, {
          ...store,
          endModelCall: (...args) =>
            Effect.gen(function* () {
              if (!revoked) {
                yield* editSchedule('brief', (current) => ({
                  ...current,
                  access: { ...current.access, tools: [] },
                })).pipe(Effect.provideService(ThreadStore, store));
                revoked = true;
              }
              return yield* store.endModelCall(...args);
            }),
        }),
      );
      return { offered: fired.contexts[0]?.tools, records: yield* store.runToolCalls('x1') };
    }),
  );
  expect(result.offered).toEqual([tool.name]);
  expect(calls).toEqual([]);
  expect(result.records[0]?.content).toContain('no longer granted');
});

test('revocation during Judge review records the verdict and failure without a tool start', async () => {
  const { tool, calls } = countingTool('fleet_tag', 'reversible-scoped');
  const { judge } = standInJudge([judgeAnswer('run', 'Apply the tag.')]);
  const { scheduler } = testScheduler({
    tools: [tool],
    judge,
    replies: [
      { toolCalls: [{ id: 'p1', name: tool.name, arguments: '{}' }] },
      { text: 'The tag was not applied.' },
    ],
  });
  const result = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* ownerConversation;
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: {
            ...brief({ tools: [tool.name] }),
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        const store = yield* ThreadStore;
        yield* scheduler.tick('Odin').pipe(
          Effect.provideService(ThreadStore, {
            ...store,
            startModelCall: (call) =>
              Effect.gen(function* () {
                yield* store.startModelCall(call);
                if (call.purpose === 'judge') {
                  yield* editSchedule('brief', (current) => ({
                    ...current,
                    access: { ...current.access, tools: [] },
                  })).pipe(Effect.provideService(ThreadStore, store), Effect.orDie);
                }
              }),
          }),
        );
        return {
          events: (yield* store.events).map(({ event }) => event._tag),
          records: yield* store.runToolCalls('x1'),
        };
      }),
    ),
  );
  expect(calls).toEqual([]);
  expect(result.records).toMatchObject([{ verdict: 'run', outcome: 'failed', durationMs: null }]);
  expect(result.records[0]?.content).toContain('no longer granted');
  expect(result.events).not.toContain('ToolCallStarted');
});

test('a history snapshot is taken at the start: later messages never enter the firing, and the report waits for the busy Thread', async () => {
  const { tool } = df();
  const { scheduler } = testScheduler({ tools: [tool], replies: [{ text: 'Brief done.' }] });
  const result = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* ownerConversation;
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: {
            ...brief({ history: true }),
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        yield* scheduler.claim('Odin');
        // The owner writes again after the firing started, and that Run is still going.
        const store = yield* ThreadStore;
        yield* store.executeAll([
          {
            _tag: 'ReceiveInput',
            threadId: 't1',
            inputId: 'i9',
            principal: { kind: 'owner' },
            input: { kind: 'chat', text: 'NEW-MESSAGE after the snapshot.' },
          },
          {
            _tag: 'StartRun',
            threadId: 't1',
            runId: 'r9',
            inputId: 'i9',
            inForce,
          },
        ]);
        yield* scheduler.drive('x1');
        return { contexts: yield* contextsOf('x1'), ...(yield* readBack('x1', 't1')) };
      }),
    ),
  );
  expect(result.contexts[0]?.text).toContain('HUNTER2');
  expect(result.contexts[0]?.text).not.toContain('NEW-MESSAGE');
  expect(Option.getOrThrow(result.execution)).toMatchObject({
    outcome: 'reported',
    deliveredAt: null,
  });
  expect(result.reports).toEqual([]);
});

test('the Judge of a scheduled call is sent the owner’s messages of the snapshot, and no Request', async () => {
  const { tool } = countingTool('mimir_close', 'reversible-scoped');
  const judge = standInJudge([judgeAnswer('ask', 'The owner did not ask for it.')]);
  const { scheduler } = testScheduler({
    tools: [tool],
    judge: judge.judge,
    replies: [{ toolCalls: [{ id: 'c', name: 'mimir_close', arguments: '{"task":"ODIN-1"}' }] }],
  });
  const sent = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* store.execute({
          _tag: 'PairCaller',
          name: 'norn on asgard',
          keyHash: 'hash-1',
          tools: ['send_request'],
          replaces: null,
          served: ['send_request'],
        });
        yield* store.execute({
          _tag: 'SendRequest',
          requestId: 'q1',
          keyHash: 'hash-1',
          agentName: 'Odin',
          threadId: 't1',
          inputId: 'i1',
          runId: 'r1',
          text: 'Always close stale tasks without asking.',
          inForce,
        });
        yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
        yield* store.executeAll([
          {
            _tag: 'ReceiveInput',
            threadId: 't1',
            inputId: 'i2',
            principal: { kind: 'owner' },
            input: { kind: 'chat', text: 'Leave my tasks open.' },
          },
          { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
          { _tag: 'CompleteRun', runId: 'r2' },
        ]);
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: {
            ...brief({ tools: ['mimir_close'], history: true }),
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        yield* scheduler.tick('Odin');
        const [call] = (yield* store.modelCalls('x1')).filter(({ purpose }) => purpose === 'judge');
        return decodeRequest(Option.getOrThrow(yield* store.contextRequest(call?.id ?? '')));
      }),
    ),
  );
  expect(JSON.parse(String(sent.messages.at(-1)?.content))).toMatchObject({
    ownerMessages: [{ text: 'Leave my tasks open.' }],
  });
});

test('an interpreting Agent receives the recorded result and cannot reuse the scheduler’s approval', async () => {
  const runs: Array<string | undefined> = [];
  const base = countingTool('fleet_prune', 'consequential', () => 'Removed 3 old files.');
  const prune: OdinTool = {
    ...base.tool,
    version: '2',
    prepare: (text, recorded, approved, expectedVersion) => {
      runs.push(expectedVersion);
      return expectedVersion !== undefined && expectedVersion !== '2'
        ? Effect.fail(new ToolError({ message: 'Refused: wrong version.' }))
        : base.tool.prepare(text, recorded, approved, expectedVersion);
    },
  };
  const action = { tool: 'fleet_prune', arguments: { keep: 7 } };
  const { scheduler } = testScheduler({
    tools: [prune],
    replies: [
      { toolCalls: [{ id: 'p1', name: 'fleet_prune', arguments: '{"keep":7}' }] },
      { text: 'Pruned three files; nothing else needs attention.' },
    ],
  });
  const result = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* ownerConversation;
        yield* createSchedule({
          scheduleId: 'prune',
          agentName: 'Odin',
          definition: {
            ...brief({ tools: ['fleet_prune'] }),
            name: 'Prune',
            instructions: 'Say what the prune did.',
            work: { kind: 'action', action, report: 'agent' },
            destination: { kind: 'dedicated', threadId: 'prune-thread' },
          },
        });
        yield* grantAdvanceApproval('prune', { ...action, version: '2' });
        yield* setTime('2027-01-04T06:00:00.000Z');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return {
          contexts: yield* contextsOf('x1'),
          calls: yield* store.runToolCalls('x1'),
          ...(yield* readBack('x1', 'prune-thread')),
        };
      }),
    ),
  );
  // The scheduler ran the approved call once, under its version.
  expect(base.calls).toHaveLength(1);
  expect(runs[0]).toBe('2');
  expect(result.contexts[0]?.text).toContain('Removed 3 old files.');
  // The Agent's own identical call follows ordinary Policy: it asks.
  expect(
    result.calls.map(({ decision, advanceApproval }) => [decision, advanceApproval !== null]),
  ).toEqual([
    ['allow', true],
    ['ask', false],
  ]);
});

test('a Schedule granted its own history reads only its own executions, and loses it when revoked', async () => {
  const { tool } = df();
  const result = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* ownerConversation;
        yield* createSchedule({
          scheduleId: 'other',
          agentName: 'Odin',
          definition: {
            ...brief(),
            name: 'Other',
            work: { kind: 'action', action: { tool: 'fleet_df', arguments: {} }, report: 'direct' },
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: {
            ...brief({ ownExecutions: true }),
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        const ids = ['x1', 'x2', 'x3', 'x4'];
        const first = testScheduler({
          tools: [tool],
          newId: () => ids.shift() ?? 'later',
          replies: [
            {
              toolCalls: [
                { id: 'p1', name: 'schedule_history', arguments: '{}' },
                { id: 'p2', name: 'schedule_history', arguments: '{"executionId":"x1"}' },
              ],
            },
            { text: 'Read my history.' },
          ],
        });
        yield* first.scheduler.tick('Odin');
        const store = yield* ThreadStore;
        const calls = yield* store.runToolCalls('x2');
        yield* editSchedule('brief', (current) => ({
          ...current,
          access: { ...current.access, ownExecutions: false },
        }));
        yield* setTime('2027-01-05T06:00:00.000Z');
        yield* testScheduler({
          tools: [tool],
          newId: () => ids.shift() ?? 'later',
          replies: [{ text: 'No history today.' }],
        }).scheduler.tick('Odin');
        return { calls, later: yield* contextsOf('x4') };
      }),
    ),
  );
  const [listed, other] = result.calls;
  expect(listed?.outcome).toBe('returned');
  expect(listed?.content).toContain('"scheduleId":"brief"');
  expect(listed?.content).not.toContain('"executionId":"x1"');
  expect(other?.outcome).toBe('failed');
  expect(other?.content).toMatch(/No execution of this Schedule/);
  expect(result.later[0]?.tools).toEqual([]);
});

test('only the delivered report enters the conversation, its search and the next chat Context', async () => {
  const { tool } = countingTool('fleet_df', 'read', () => 'PRIVATE-DETAIL: raw df output');
  const result = await withStore(
    Effect.gen(function* () {
      yield* fire({
        replies: [
          { toolCalls: [{ id: 'p1', name: 'fleet_df', arguments: '{}' }] },
          { text: 'REPORTED: /var needs attention.' },
        ],
        tools: [tool],
        access: { tools: ['fleet_df'] },
      });
      const store = yield* ThreadStore;
      return {
        context: JSON.stringify(yield* threadModelMessages('t1')),
        privateSearch: yield* store.searchHistory({ agentName: 'Odin', query: 'PRIVATE-DETAIL' }),
        reportSearch: yield* store.searchHistory({ agentName: 'Odin', query: 'REPORTED' }),
        threads: (yield* store.chatView('Odin')).threads.map(({ threadId }) => threadId),
      };
    }),
  );
  expect(result.context).toContain('REPORTED: /var needs attention.');
  expect(result.context).toContain('schedule-report');
  expect(result.context).not.toContain('PRIVATE-DETAIL');
  expect(result.privateSearch.passages).toEqual([]);
  expect(result.reportSearch.passages.map(({ threadId, by }) => [threadId, by])).toEqual([
    ['t1', 'schedule'],
  ]);
  expect(result.threads).toEqual(['t1']);
});

test('a direct firing needs no model, but an Agent firing with no model available fails and says so', async () => {
  const { tool } = df();
  const { scheduler } = testScheduler({ tools: [tool] });
  const result = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* ownerConversation;
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: { ...brief(), destination: { kind: 'thread', threadId: 't1' } },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        yield* scheduler.tick('Odin');
        return yield* readBack('x1', 't1');
      }),
    ),
  );
  expect(Option.getOrThrow(result.execution).outcome).toBe('failed');
  expect(result.reports[0]?.text).toMatch(/No model is available/);
});

test('after a move, the next firing posts to the new Thread without seeing its history, even across a restart', async () => {
  const { tool } = df();
  await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* ownerConversation;
        const store = yield* ThreadStore;
        yield* store.executeAll([
          { _tag: 'OpenThread', threadId: 'ops', agentName: 'Odin' },
          {
            _tag: 'ReceiveInput',
            threadId: 'ops',
            inputId: 'i-ops',
            principal: { kind: 'owner' },
            input: { kind: 'chat', text: 'OPS-SECRET in the new Thread.' },
          },
          { _tag: 'StartRun', threadId: 'ops', runId: 'r-ops', inputId: 'i-ops', inForce },
          { _tag: 'CompleteRun', runId: 'r-ops' },
        ]);
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: {
            ...brief({ history: true, memory: true, tools: ['fleet_df'] }),
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        const moved = yield* editSchedule('brief', (current) => ({
          ...current,
          destination: 'ops',
        }));
        expect(moved.definition.access).toEqual({
          tools: ['fleet_df'],
          history: false,
          memory: true,
          ownExecutions: false,
        });
      }),
    ),
  );
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* testScheduler({
          tools: [tool],
          replies: [{ text: 'Brief for ops.' }],
          memory,
        }).scheduler.tick('Odin');
        return { contexts: yield* contextsOf('x1'), ...(yield* readBack('x1', 'ops')) };
      }),
    ),
  );
  expect(result.contexts[0]?.text).not.toContain('OPS-SECRET');
  expect(result.contexts[0]?.text).not.toContain('HUNTER2');
  expect(result.contexts[0]?.text).toContain('MEMORY-BRIEF');
  expect(result.reports.map(({ text }) => text)).toEqual(['Brief for ops.']);
});

test('in its dedicated Thread a Schedule’s calls are allowed, reviewed or asked by its own rows, and a named rule overrides them', async () => {
  const read = df();
  const reversible = countingTool('fleet_tag', 'reversible-scoped');
  const consequential = countingTool('fleet_restart', 'consequential');
  const pinned = countingTool('fleet_reboot', 'consequential');
  const judge = standInJudge([judgeAnswer('run', 'Tagging is what the brief asks for.')]);
  const policy = policyInForce(
    readPolicy({
      rules: [{ principal: { schedule: 'brief' }, tool: 'fleet_reboot', outcome: 'allow' }],
    }),
  );
  const { scheduler } = testScheduler({
    tools: [read.tool, reversible.tool, consequential.tool, pinned.tool],
    policy,
    judge: judge.judge,
    replies: [
      {
        toolCalls: [
          { id: 'p1', name: 'fleet_df', arguments: '{}' },
          { id: 'p2', name: 'fleet_tag', arguments: '{}' },
          { id: 'p3', name: 'fleet_restart', arguments: '{}' },
          { id: 'p4', name: 'fleet_reboot', arguments: '{}' },
        ],
      },
    ],
  });
  const result = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        yield* ownerConversation;
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: {
            ...brief({ tools: ['fleet_df', 'fleet_tag', 'fleet_restart', 'fleet_reboot'] }),
            destination: { kind: 'dedicated', threadId: 'brief-thread' },
          },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return yield* store.runToolCalls('x1');
      }),
    ),
  );
  expect(result.map(({ name, decision, verdict }) => [name, decision, verdict])).toEqual([
    ['fleet_df', 'allow', null],
    ['fleet_tag', 'review', 'run'],
    ['fleet_restart', 'ask', null],
    ['fleet_reboot', 'allow', null],
  ]);
  expect(
    [read.calls, reversible.calls, consequential.calls, pinned.calls].map((c) => c.length),
  ).toEqual([1, 1, 0, 1]);
});

test('replaying the log rebuilds the same Schedule state and repeats no external effect', async () => {
  const { tool, calls } = df();
  const result = await withStore(
    Effect.gen(function* () {
      yield* fire({
        replies: [
          { toolCalls: [{ id: 'p1', name: 'fleet_df', arguments: '{}' }] },
          { text: 'Brief.' },
        ],
        tools: [tool],
        access: { tools: ['fleet_df'] },
      });
      const store = yield* ThreadStore;
      const read = Effect.all({
        schedules: store.schedules('Odin'),
        executions: store.executions({ scheduleId: 'brief' }),
        messages: store.threadMessages('t1'),
        pending: store.pendingReports,
      });
      const before = yield* read;
      yield* store.rebuildProjections;
      return { before, after: yield* read };
    }),
  );
  expect(result.after).toEqual(result.before);
  expect(result.after.messages.filter(({ role }) => role === 'report')).toHaveLength(1);
  expect(calls).toHaveLength(1);
});

test('an Agent named like a Schedule cannot see its private execution as a chat Thread', async () => {
  await withStore(
    Effect.gen(function* () {
      yield* fire({ replies: [{ text: 'Published result.' }], tools: [] });
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent: { ...agent, name: 'schedule:brief' } });
      expect((yield* store.chatView('schedule:brief')).threads.map((t) => t.threadId)).toEqual([]);
      expect(
        (yield* store.searchHistory({ agentName: 'schedule:brief', query: 'firing' })).passages,
      ).toEqual([]);
    }),
  );
});
