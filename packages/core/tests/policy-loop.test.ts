import { Effect, Option, Schema, Stream } from 'effect';
import type { Context } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import { defaultPolicy, policyInForce, readPolicy } from '../src/policy.ts';
import type { PolicyInForce } from '../src/policy.ts';
import { startRun } from '../src/run.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { savePolicy } from '../src/thread-store/policy-in-force.ts';
import { recordRun, toolCallRefused } from '../src/thread-store/record-run.ts';
import type { Judge } from '../src/judge.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { defineTool, toolRegistry } from '../src/tools.ts';
import type { OdinTool, ToolClass } from '../src/tools.ts';
import type { OdinEvent, OwnerChoiceCheck } from '../src/thread-store/events.ts';
import { agent, inForce, modelSelection, owner, tempStoreRunner, toolCallIds } from './fixtures.ts';
import { requestOf, scriptedCompletions } from './fixtures/chat-completions.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';
import { judgeAnswer, standInJudge } from './fixtures/stand-in-judge.ts';
import { recordPolicy } from './fixtures/test-tools.ts';

// The tool loop asks the Policy before every tool call starts, and
// records the outcome, the rule that gave it, and the table it came from.

const withStore = tempStoreRunner();

/** A tool of `toolClass` that records each call it runs. */
function countedTool(name: string, toolClass: ToolClass) {
  const ran: Array<string> = [];
  const tool = defineTool({
    name,
    description: `A ${toolClass} tool.`,
    toolClass,
    input: Schema.Struct({ note: Schema.String }),
    run: ({ note }) =>
      Effect.sync(() => {
        ran.push(note);
        return { done: note };
      }),
    approval: ({ note }) => ({ request: `Do “${note}”?`, approve: 'Do it', deny: 'Don’t' }),
  });
  return { tool, ran };
}

const call = (id: string, name: string) => ({ id, name, arguments: '{"note":"hi"}' });

/**
 * Receives Input `inputId` on Thread t1 and records Run `runId` through the
 * tool loop with `policy` recorded as the table in force when it starts, the
 * model answering `responses` in turn. Odin's tool call ids come from
 * `newToolCallId`: `odin-call-1` and on by default.
 */
function turn({
  runId,
  inputId,
  responses,
  tools,
  policy,
  judge,
  newToolCallId = toolCallIds(),
}: {
  readonly runId: string;
  readonly inputId: string;
  readonly responses: ReadonlyArray<ScriptedReply>;
  readonly tools: ReturnType<typeof toolRegistry>;
  readonly policy: PolicyInForce;
  readonly judge?: Judge;
  readonly newToolCallId?: () => string;
}) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* recordPolicy(policy);
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.executeAll([
      { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' },
      {
        _tag: 'ReceiveInput',
        threadId: 't1',
        inputId,
        principal: owner,
        input: { kind: 'chat', text: 'Go.' },
      },
      { _tag: 'StartRun', threadId: 't1', runId, inputId, inForce },
    ]);
    const model = scriptedCompletions(responses);
    yield* Stream.runDrain(
      recordRun({
        runId,
        threadId: 't1',
        model: modelSelection,
        tools,
        ...(judge !== undefined && { judge }),
        newToolCallId,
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
    );
  });
}

const log = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(store.events, (events) => events.map(({ event }) => event)),
);

test('a call the Policy denies never reaches its implementation, and the model is told why', async () => {
  const { tool, ran } = countedTool('delete_note', 'reversible-scoped');
  const policy = configuredPolicyOf({ rules: [{ tool: 'delete_note', outcome: 'deny' }] });

  const { events, secondRequest } = await withStore(
    Effect.gen(function* () {
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'delete_note')] }, { text: 'I could not.' }],
        tools: toolRegistry([tool]),
        policy,
      });
      const store = yield* ThreadStore;
      const second = (yield* store.modelCalls('r1'))[1];
      return {
        events: yield* log,
        secondRequest: second === undefined ? undefined : yield* store.contextRequest(second.id),
      };
    }),
  );

  expect(ran).toEqual([]);
  expect(events.filter(({ _tag }) => _tag === 'ToolCallStarted')).toEqual([]);
  expect(events.filter(({ _tag }) => _tag.startsWith('ToolCall'))).toEqual([
    {
      _tag: 'ToolCallDecided',
      threadId: 't1',
      runId: 'r1',
      toolCallId: 'odin-call-1',
      toolClass: 'reversible-scoped',
      principal: owner,
      outcome: 'deny',
      rule: { source: 'file', rule: 1 },
      tableId: policy.id,
      raisedForUnreadableRule: false,
      ownerChoice: null,
      advanceApproval: null,
    },
    {
      _tag: 'ToolCallEnded',
      threadId: 't1',
      runId: 'r1',
      step: 2,
      toolCallId: 'odin-call-1',
      outcome: 'refused',
      content: toolCallRefused.deny,
      durationMs: null,
      nothingToReport: false,
    },
  ]);
  expect(
    requestOf(Option.getOrThrow(secondRequest ?? Option.none())).messages.at(-1),
  ).toMatchObject({
    role: 'tool',
    tool_call_id: 'odin-call-1',
    content: toolCallRefused.deny,
  });
  expect(events.at(-1)).toMatchObject({ _tag: 'RunCompleted' });
});

// The owner's consequential calls are reviewed by the default rows
// (tests/judge.test.ts). A call the Policy asks about waits for the owner
// (tests/waiting-run.test.ts).
test('a call the Policy marks review never reaches its implementation unjudged: a Run given no Judge asks the owner', async () => {
  const { tool, ran } = countedTool('send_note', 'consequential');

  const { events, approvals } = await withStore(
    Effect.gen(function* () {
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'send_note')] }, { text: 'Not yet.' }],
        tools: toolRegistry([tool]),
        policy: defaultPolicy,
      });
      return { events: yield* log, approvals: yield* (yield* ThreadStore).approvals('t1') };
    }),
  );

  expect(ran).toEqual([]);
  expect(events.find(({ _tag }) => _tag === 'ToolCallDecided')).toMatchObject({
    outcome: 'review',
  });
  expect(events.find(({ _tag }) => _tag === 'JudgeVerdictRecorded')).toMatchObject({
    verdict: 'ask',
    failure: 'failed',
  });
  expect(approvals).toMatchObject([{ toolCallId: 'odin-call-1', why: { source: 'judge' } }]);
  expect(events.at(-1)).toMatchObject({ _tag: 'RunWaiting' });
});

test('a call the Policy allows runs, and its record names its outcome, its rule and its table', async () => {
  const { tool, ran } = countedTool('send_note', 'consequential');
  const policy = configuredPolicyOf({
    rules: [{ principal: 'owner', toolClass: 'consequential', outcome: 'allow' }],
  });

  const events = await withStore(
    Effect.gen(function* () {
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'send_note')] }, { text: 'Sent.' }],
        tools: toolRegistry([tool]),
        policy,
      });
      return yield* log;
    }),
  );

  expect(ran).toEqual(['hi']);
  expect(events.filter(({ _tag }) => _tag.startsWith('ToolCall')).map(({ _tag }) => _tag)).toEqual([
    'ToolCallDecided',
    'ToolCallStarted',
    'ToolCallEnded',
  ]);
  expect(events.find(({ _tag }) => _tag === 'ToolCallDecided')).toMatchObject({
    outcome: 'allow',
    rule: { source: 'file', rule: 1 },
    tableId: policy.id,
  });
});

/** Two reads in one reply, with call ids of the Run's own. */
function twoCalls(runId: string): ReadonlyArray<ScriptedReply> {
  return [
    { toolCalls: [call(`${runId}-1`, 'lookup_note'), call(`${runId}-2`, 'lookup_note')] },
    { text: 'Read.' },
  ];
}

test('a decision records no table: each call is decided under the table recorded last', async () => {
  const { tool } = countedTool('lookup_note', 'read');
  const tools = toolRegistry([tool]);
  const first = configuredPolicyOf({ rules: [{ toolClass: 'consequential', outcome: 'ask' }] });
  const changed = configuredPolicyOf({ rules: [{ toolClass: 'consequential', outcome: 'deny' }] });

  const events = await withStore(
    Effect.gen(function* () {
      yield* turn({ runId: 'r1', inputId: 'i1', responses: twoCalls('r1'), tools, policy: first });
      yield* turn({
        runId: 'r2',
        inputId: 'i2',
        responses: twoCalls('r2'),
        tools,
        policy: changed,
      });
      return yield* log;
    }),
  );

  expect(
    events.flatMap((event) => (event._tag === 'PolicyTableRecorded' ? [event.tableId] : [])),
  ).toEqual([first.id, changed.id]);
  expect(
    events.flatMap((event) =>
      event._tag === 'ToolCallDecided' ? [[event.runId, event.tableId]] : [],
    ),
  ).toEqual([
    ['r1', first.id],
    ['r1', first.id],
    ['r2', changed.id],
    ['r2', changed.id],
  ]);
});

test('two Runs on one Thread whose model reuses a tool call id each decide and run their own call', async () => {
  // Some providers number a response's tool calls from zero every time, so a
  // Thread's next Run can make a call with an id an earlier Run already used.
  const { tool, ran } = countedTool('lookup_note', 'read');
  const tools = toolRegistry([tool]);
  const responses = [{ toolCalls: [call('call-1', 'lookup_note')] }, { text: 'Read.' }];
  const newToolCallId = toolCallIds();

  const events = await withStore(
    Effect.gen(function* () {
      for (const [runId, inputId] of [
        ['r1', 'i1'],
        ['r2', 'i2'],
      ] as const) {
        yield* turn({ runId, inputId, responses, tools, policy: defaultPolicy, newToolCallId });
      }
      return yield* log;
    }),
  );

  expect(ran).toEqual(['hi', 'hi']);
  expect(
    events.flatMap((event) =>
      event._tag.startsWith('ToolCall') && 'toolCallId' in event
        ? [[event._tag, event.runId, event.toolCallId]]
        : [],
    ),
  ).toEqual([
    ['ToolCallDecided', 'r1', 'odin-call-1'],
    ['ToolCallStarted', 'r1', 'odin-call-1'],
    ['ToolCallEnded', 'r1', 'odin-call-1'],
    ['ToolCallDecided', 'r2', 'odin-call-2'],
    ['ToolCallStarted', 'r2', 'odin-call-2'],
    ['ToolCallEnded', 'r2', 'odin-call-2'],
  ]);
  expect(events.filter(({ _tag }) => _tag === 'RunCompleted')).toHaveLength(2);
});

test('while a rule cannot be read, a call the rules allow asks the owner, and the Approval says an unreadable rule raised it', async () => {
  const { tool, ran } = countedTool('rename_note', 'reversible-scoped');
  const policy = configuredPolicyOf({ rules: [{ toolClass: 'destructive', outcome: 'deny' }] });

  const events = await withStore(
    Effect.gen(function* () {
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'rename_note')] }],
        tools: toolRegistry([tool]),
        policy,
      });
      return yield* log;
    }),
  );

  expect(ran).toEqual([]);
  expect(events.find(({ _tag }) => _tag === 'ToolCallDecided')).toMatchObject({
    outcome: 'ask',
    rule: { source: 'default', row: 'owner-reversible-scoped' },
    raisedForUnreadableRule: true,
  });
  expect(events.find(({ _tag }) => _tag === 'ApprovalRequested')).toMatchObject({
    why: {
      source: 'policy',
      rule: { source: 'default', row: 'owner-reversible-scoped' },
      raisedForUnreadableRule: true,
    },
  });
  expect(events.at(-1)).toMatchObject({ _tag: 'RunWaiting' });
});

test('the owner’s read runs unasked while a rule cannot be read, and after the rule is removed', async () => {
  const { tool, ran } = countedTool('lookup_note', 'read');
  const broken = configuredPolicyOf({ rules: [{ toolClass: 'destructive', outcome: 'deny' }] });

  const events = await withStore(
    Effect.gen(function* () {
      for (const [n, policy] of [broken, configuredPolicyOf({ rules: [] })].entries()) {
        yield* turn({
          runId: `r${n}`,
          inputId: `i${n}`,
          responses: [{ toolCalls: [call('call-1', 'lookup_note')] }, { text: 'Found.' }],
          tools: toolRegistry([tool]),
          policy,
          newToolCallId: () => `odin-call-${n}`,
        });
      }
      return yield* log;
    }),
  );

  expect(ran).toEqual(['hi', 'hi']);
  const allowed = { outcome: 'allow', raisedForUnreadableRule: false };
  expect(events.filter(({ _tag }) => _tag === 'ToolCallDecided')).toMatchObject([allowed, allowed]);
});

/** Every row of the Policy's projections. */
const policyRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    tables: yield* sql`SELECT * FROM policy_tables ORDER BY sequence`,
    toolCalls: yield* sql`SELECT * FROM tool_calls ORDER BY run_id, reply_step, position`,
  };
});

test('rebuilding the projections reproduces the recorded tables and each decision', async () => {
  const { tool: lookup } = countedTool('lookup_note', 'read');
  const { tool: send } = countedTool('send_note', 'consequential');
  const [live, rebuilt] = await withStore(
    Effect.gen(function* () {
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [
          { toolCalls: [call('call-1', 'lookup_note'), call('call-2', 'send_note')] },
          { text: 'Done.' },
        ],
        tools: toolRegistry([lookup, send]),
        policy: defaultPolicy,
      });
      const before = yield* policyRows;
      yield* (yield* ThreadStore).rebuildProjections;
      return [before, yield* policyRows] as const;
    }),
  );

  expect(rebuilt).toEqual(live);
  expect(live.tables).toHaveLength(1);
  expect(live.toolCalls).toMatchObject([
    {
      id: 'odin-call-1',
      policy_outcome: 'allow',
      policy_table: defaultPolicy.id,
      outcome: 'returned',
    },
    {
      id: 'odin-call-2',
      policy_outcome: 'review',
      policy_table: defaultPolicy.id,
      judge_verdict: 'ask',
      outcome: null,
    },
  ]);
});

test('upgrading a store from before the Policy gives what a rebuild gives', async () => {
  // A Run whose read ran before the Policy existed, in a store taken back to
  // before migration 0008: the next open runs the migration again on it.
  const { tool } = countedTool('lookup_note', 'read');
  await withStore(
    Effect.gen(function* () {
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'lookup_note')] }, { text: 'Read.' }],
        tools: toolRegistry([tool]),
        policy: defaultPolicy,
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM events WHERE type IN ('ToolCallDecided', 'PolicyTableRecorded')`;
      yield* sql`DROP TABLE policy_tables`;
      for (const column of ['policy_outcome', 'policy_rule', 'policy_table', 'policy_raised']) {
        yield* sql`ALTER TABLE tool_calls DROP COLUMN ${sql(column)}`;
      }
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 8`;
    }),
  );

  const [upgraded, rebuilt] = await withStore(
    Effect.gen(function* () {
      const before = yield* policyRows;
      yield* (yield* ThreadStore).rebuildProjections;
      return [before, yield* policyRows] as const;
    }),
  );

  expect(upgraded).toEqual(rebuilt);
  expect(upgraded.toolCalls).toMatchObject([{ id: 'odin-call-1', policy_outcome: null }]);
});

// ---- A save while a Run works (docs/thread-store.md, "The tool loop")

/** Saves `rules` from the table in force, as the owner does from the Policy page, through `context`'s store. */
const ownerSaves = (context: Context.Context<ThreadStore>, rules: ReadonlyArray<Schema.Json>) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const { tableId } = Option.getOrThrow(yield* store.policyTable);
    yield* savePolicy({ revision: tableId, rules });
  }).pipe(Effect.provideContext(context), Effect.orDie);

const deniesDelete = [{ tool: 'delete_note', outcome: 'deny' }];
const deniesSend = [{ tool: 'send_note', outcome: 'deny' }];

/** Each decision of the log: the call, the table it names and its outcome. */
const decisionsIn = (events: ReadonlyArray<OdinEvent>) =>
  events.flatMap((event) =>
    event._tag === 'ToolCallDecided' ? [[event.toolCallId, event.tableId, event.outcome]] : [],
  );

test('a table the owner saves while a Run works decides the Run’s next call, and the decision names it', async () => {
  const { tool: remove, ran } = countedTool('delete_note', 'reversible-scoped');

  const events = await withStore(
    Effect.gen(function* () {
      const context = yield* Effect.context<ThreadStore>();
      const lookup = defineTool({
        name: 'lookup_note',
        description: 'Look a note up.',
        toolClass: 'read',
        input: Schema.Struct({ note: Schema.String }),
        run: () => Effect.as(ownerSaves(context, deniesDelete), { found: true }),
        approval: () => ({ request: 'Look?', approve: 'Look', deny: 'Don’t' }),
      });
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [
          { toolCalls: [call('call-1', 'lookup_note')] },
          { toolCalls: [call('call-2', 'delete_note')] },
          { text: 'Done.' },
        ],
        tools: toolRegistry([lookup, remove]),
        policy: defaultPolicy,
      });
      return yield* log;
    }),
  );

  const saved = configuredPolicyOf({ rules: deniesDelete });
  expect(ran).toEqual([]);
  expect(decisionsIn(events)).toEqual([
    ['odin-call-1', defaultPolicy.id, 'allow'],
    ['odin-call-2', saved.id, 'deny'],
  ]);
  expect(
    events.flatMap((event) => (event._tag === 'PolicyTableRecorded' ? [event.source] : [])),
  ).toEqual(['file', 'owner']);
});

test('a save between a call’s decision and its commit makes the loop decide the call again under the saved table', async () => {
  let checks = 0;
  const ran: Array<string> = [];

  const events = await withStore(
    Effect.gen(function* () {
      const context = yield* Effect.context<ThreadStore>();
      // The check runs after the loop read the table, before the decision
      // commits: the first one saves a table that denies the call.
      const remove = defineTool({
        name: 'delete_note',
        description: 'Delete a note.',
        toolClass: 'reversible-scoped',
        input: Schema.Struct({ note: Schema.String }),
        check: () =>
          Effect.suspend(() => {
            checks += 1;
            return checks === 1
              ? Effect.as(ownerSaves(context, deniesDelete), null)
              : Effect.succeed(null);
          }),
        run: ({ note }) => Effect.sync(() => ran.push(note)),
        approval: () => ({ request: 'Delete?', approve: 'Delete', deny: 'Keep' }),
      });
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'delete_note')] }, { text: 'Done.' }],
        tools: toolRegistry([remove]),
        policy: defaultPolicy,
      });
      return yield* log;
    }),
  );

  expect(checks).toBe(2);
  expect(ran).toEqual([]);
  expect(decisionsIn(events)).toEqual([
    ['odin-call-1', configuredPolicyOf({ rules: deniesDelete }).id, 'deny'],
  ]);
  expect(events.find(({ _tag }) => _tag === 'ToolCallEnded')).toMatchObject({
    outcome: 'refused',
    step: 2,
  });
  expect(events.at(-1)).toMatchObject({ _tag: 'RunCompleted' });
});

/** A Judge that answers `verdict`, and saves `rules` through `context`'s store while it judges. */
function savingJudge(
  context: Context.Context<ThreadStore>,
  rules: ReadonlyArray<Schema.Json>,
  verdict: 'run' | 'ask' = 'run',
) {
  const standIn = standInJudge([judgeAnswer(verdict, 'The owner asked for it.')]);
  const judge: Judge = {
    ...standIn.judge,
    chunks: (judged) =>
      Stream.unwrap(Effect.as(ownerSaves(context, rules), standIn.judge.chunks(judged))),
  };
  return { judge, state: standIn.state };
}

test('a reviewed call whose new outcome is still review keeps the Judge’s verdict', async () => {
  const { tool: send, ran } = countedTool('send_note', 'consequential');
  const unrelated = [{ tool: 'delete_note', outcome: 'deny' }];

  const { events, judged } = await withStore(
    Effect.gen(function* () {
      const { judge, state } = savingJudge(yield* Effect.context<ThreadStore>(), unrelated);
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'send_note')] }, { text: 'Sent.' }],
        tools: toolRegistry([send]),
        policy: defaultPolicy,
        judge,
      });
      return { events: yield* log, judged: state.requests };
    }),
  );

  expect(judged).toBe(1);
  expect(ran).toEqual(['hi']);
  expect(decisionsIn(events)).toEqual([
    ['odin-call-1', configuredPolicyOf({ rules: unrelated }).id, 'review'],
  ]);
  expect(events.filter(({ _tag }) => _tag === 'JudgeVerdictRecorded')).toMatchObject([
    { toolCallId: 'odin-call-1', verdict: 'run' },
  ]);
});

test('a reviewed call the saved table no longer reviews follows its new outcome, and the Judge’s Model call ends with no verdict', async () => {
  const { tool: send, ran } = countedTool('send_note', 'consequential');

  const { events, judgeCall } = await withStore(
    Effect.gen(function* () {
      const { judge } = savingJudge(yield* Effect.context<ThreadStore>(), deniesSend);
      yield* turn({
        runId: 'r1',
        inputId: 'i1',
        responses: [{ toolCalls: [call('call-1', 'send_note')] }, { text: 'Not sent.' }],
        tools: toolRegistry([send]),
        policy: defaultPolicy,
        judge,
      });
      const calls = yield* (yield* ThreadStore).modelCalls('r1');
      return { events: yield* log, judgeCall: calls.find(({ purpose }) => purpose === 'judge') };
    }),
  );

  expect(ran).toEqual([]);
  expect(events.filter(({ _tag }) => _tag === 'JudgeVerdictRecorded')).toEqual([]);
  expect(decisionsIn(events)).toEqual([
    ['odin-call-1', configuredPolicyOf({ rules: deniesSend }).id, 'deny'],
  ]);
  expect(events.find(({ _tag }) => _tag === 'ToolCallEnded')).toMatchObject({
    outcome: 'refused',
    content: toolCallRefused.deny,
    step: 2,
  });
  expect(judgeCall).toMatchObject({ outcome: 'finished', events: [] });
  expect(judgeCall?.endedAt).not.toBeNull();
});

/** The table in force for a configuration whose policy section is `section`. */
function configuredPolicyOf(section: Schema.Json): PolicyInForce {
  return policyInForce(readPolicy(section));
}

// ---- A tool's check of the owner's choices (docs/thread-store.md, "The tool loop")

/** A reversible, scoped tool whose check reads `reading`, and records each call it runs. */
function checkedTool(reading: OwnerChoiceCheck) {
  const ran: Array<string> = [];
  const tool = defineTool({
    name: 'retitle',
    description: 'Give something a title.',
    toolClass: 'reversible-scoped',
    input: Schema.Struct({ note: Schema.String }),
    check: () => Effect.succeed(reading),
    run: ({ note }) =>
      Effect.sync(() => {
        ran.push(note);
        return { done: note };
      }),
    approval: ({ note }) => ({ request: `Retitle “${note}”?`, approve: 'Do it', deny: 'Don’t' }),
  });
  return { tool, ran };
}

const ownersTitle = { choice: 'title', value: 'Mine', byOwner: true, raised: true } as const;

/** Runs one call of the checked tool under `policy` and answers the log. */
const checkedTurn = (tool: OdinTool, policy: PolicyInForce, args = '{"note":"hi"}') =>
  Effect.gen(function* () {
    yield* turn({
      runId: 'r1',
      inputId: 'i1',
      responses: [
        { toolCalls: [{ id: 'call-1', name: 'retitle', arguments: args }] },
        { text: 'Ok.' },
      ],
      tools: toolRegistry([tool]),
      policy,
    });
    return yield* log;
  });

const decisionIn = (events: ReadonlyArray<OdinEvent>) =>
  events.find((event) => event._tag === 'ToolCallDecided');
const approvalIn = (events: ReadonlyArray<OdinEvent>) =>
  events.find((event) => event._tag === 'ApprovalRequested');

test('a check that finds the call would change the owner’s choice raises the Policy’s allow to an ask, and the decision records what it read', async () => {
  const { tool, ran } = checkedTool(ownersTitle);

  const events = await withStore(checkedTurn(tool, defaultPolicy));

  expect(ran).toEqual([]);
  expect(decisionIn(events)).toMatchObject({
    outcome: 'ask',
    rule: { source: 'default', row: 'owner-reversible-scoped' },
    raisedForUnreadableRule: false,
    ownerChoice: ownersTitle,
  });
  expect(approvalIn(events)).toMatchObject({ why: { source: 'owner-choice', choice: 'title' } });
});

test('a check never lowers an outcome: a deny stays a deny, and the decision says the check raised nothing', async () => {
  const { tool, ran } = checkedTool(ownersTitle);
  const policy = configuredPolicyOf({ rules: [{ tool: 'retitle', outcome: 'deny' }] });

  const events = await withStore(checkedTurn(tool, policy));

  expect(ran).toEqual([]);
  expect(decisionIn(events)).toMatchObject({
    outcome: 'deny',
    ownerChoice: { ...ownersTitle, raised: false },
  });
  expect(events.find((event) => event._tag === 'ToolCallEnded')).toMatchObject({
    outcome: 'refused',
  });
});

test('the Policy’s own ask keeps the Policy’s rule as the reason', async () => {
  const { tool } = checkedTool(ownersTitle);
  const policy = configuredPolicyOf({ rules: [{ tool: 'retitle', outcome: 'ask' }] });

  const events = await withStore(checkedTurn(tool, policy));

  expect(decisionIn(events)).toMatchObject({
    outcome: 'ask',
    ownerChoice: { ...ownersTitle, raised: false },
  });
  expect(approvalIn(events)).toMatchObject({
    why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  });
});

test('a call that changes no choice of the owner follows the Policy as before', async () => {
  const { tool, ran } = checkedTool({ ...ownersTitle, byOwner: false, raised: false });

  const events = await withStore(checkedTurn(tool, defaultPolicy));

  expect(ran).toEqual(['hi']);
  expect(decisionIn(events)).toMatchObject({
    outcome: 'allow',
    ownerChoice: { ...ownersTitle, byOwner: false, raised: false },
  });
  expect(approvalIn(events)).toBeUndefined();
});

test('a decision records no check for a tool that has none', async () => {
  const { tool } = countedTool('retitle', 'reversible-scoped');

  const events = await withStore(checkedTurn(tool, defaultPolicy));

  expect(decisionIn(events)).toMatchObject({ outcome: 'allow', ownerChoice: null });
});

test('a decision records no check when the arguments do not fit, and the call fails unraised', async () => {
  const { tool, ran } = checkedTool(ownersTitle);

  const events = await withStore(checkedTurn(tool, defaultPolicy, '{"title":1}'));

  expect(ran).toEqual([]);
  expect(decisionIn(events)).toMatchObject({ outcome: 'allow', ownerChoice: null });
  expect(events.find((event) => event._tag === 'ToolCallEnded')).toMatchObject({
    outcome: 'failed',
  });
});

test('rebuilding the projections keeps what each decision’s check read', async () => {
  const { tool } = checkedTool(ownersTitle);
  const rows = Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`SELECT id, policy_outcome, owner_choice FROM tool_calls ORDER BY id`,
  );

  const [live, rebuilt] = await withStore(
    Effect.gen(function* () {
      yield* checkedTurn(tool, defaultPolicy);
      const live = yield* rows;
      yield* (yield* ThreadStore).rebuildProjections;
      return [live, yield* rows] as const;
    }),
  );

  expect(live).toEqual([
    { id: 'odin-call-1', policy_outcome: 'ask', owner_choice: JSON.stringify(ownersTitle) },
  ]);
  expect(rebuilt).toEqual(live);
});

test.each([
  { scoped: 'allow', outcome: 'review', row: 'owner-consequential', runs: 1 },
  { scoped: 'review', outcome: 'review', row: null, runs: 1 },
  { scoped: 'ask', outcome: 'ask', row: null, runs: 0 },
  { scoped: 'deny', outcome: 'deny', row: null, runs: 0 },
])(
  'a Workspace $scoped records the rule that actually governs the tool call',
  async ({ scoped, outcome, row, runs }) => {
    const { tool, ran } = countedTool('send_note', row ? 'consequential' : 'reversible-scoped');
    const { judge, state } = standInJudge([judgeAnswer('run', 'Send it.')]);
    const policy = configuredPolicyOf({
      rules: [{ tool: tool.name, workspace: 'lab', outcome: scoped }],
    });
    const events = await withStore(
      Effect.gen(function* () {
        yield* turn({
          runId: 'r1',
          inputId: 'i1',
          responses: [{ toolCalls: [call('call-1', tool.name)] }, { text: 'Done.' }],
          tools: toolRegistry([tool]),
          policy,
          judge,
        });
        return yield* log;
      }),
    );
    expect(events.find(({ _tag }) => _tag === 'ToolCallDecided')).toMatchObject({
      tableId: policy.id,
      rule: row ? { source: 'default', row } : { source: 'file', rule: 1 },
      outcome,
      raisedForUnreadableRule: false,
    });
    expect(state.requests).toBe(outcome === 'review' ? 1 : 0);
    expect(ran).toHaveLength(runs);
  },
);
