import { Effect, Exit, Option } from 'effect';
import type { Schema } from 'effect';
import { SqlClient } from 'effect/sql';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import type { MockInstance } from 'vite-plus/test';
import {
  defaultPolicy,
  defaultRows,
  policyFileDiffers,
  policyInForce,
  readPolicy,
} from '../src/policy.ts';
import { savePolicy, setUpPolicy } from '../src/thread-store/policy-in-force.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { createSchedule } from '../src/schedules/operations.ts';
import { agent, inForce as runInForce, owner, tempStoreRunner } from './fixtures.ts';
import { otherAgent } from './fixtures/history.ts';
import { at, countingTool, setTime, testScheduler } from './fixtures/scheduler.ts';
import { judgeAnswer, standInJudge } from './fixtures/stand-in-judge.ts';
import { recordPolicy } from './fixtures/test-tools.ts';

// The configuration file sets the Policy's table up once, and the Thread store
// owns it after that (docs/thread-store.md, "The Policy's records"
// and "Editing the Policy").

const withStore = tempStoreRunner();

let warn: MockInstance<typeof console.error>;
beforeEach(() => {
  warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
});
const warnings = () => warn.mock.calls.map(([message]: ReadonlyArray<unknown>) => message);

const asksForNotes = { rules: [{ tool: 'send_note', outcome: 'ask' }] } as const;
const deniesNotes = { rules: [{ tool: 'send_note', outcome: 'deny' }] } as const;
const withUnreadable = {
  rules: [
    { tool: 'send_note', outcome: 'ask' },
    { toolClass: 'destructive', outcome: 'deny' },
  ],
} as const;
const unreadableWarning =
  'The policy’s rule 2 cannot be read: it names the Tool class "destructive", which is not read, reversible-scoped or consequential. The other rules still apply. Until the rule is fixed, every tool call that is not denied asks the owner first, except reads in the owner’s chats and Schedules. Direct calls are refused.';

const policyLog = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(store.events, (events) =>
    events.flatMap(({ event }) => (event._tag === 'PolicyTableRecorded' ? [event] : [])),
  ),
);
const inForce = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(store.policyTable, Option.getOrThrow),
);

test('a store with no table records the file’s table, from the file', async () => {
  const { log, stored } = await withStore(
    Effect.gen(function* () {
      yield* setUpPolicy(asksForNotes);
      return { log: yield* policyLog, stored: yield* inForce };
    }),
  );

  const expected = policyInForce(readPolicy(asksForNotes));
  expect(log).toEqual([
    {
      _tag: 'PolicyTableRecorded',
      tableId: expected.id,
      table: expected.table,
      source: 'file',
    },
  ]);
  expect(stored).toMatchObject({ tableId: expected.id, table: expected.table, source: 'file' });
  expect(warnings()).toEqual([]);
});

test('a store with no table and no policy section starts with the default rows alone', async () => {
  const stored = await withStore(Effect.andThen(setUpPolicy(undefined), inForce));

  expect(stored).toMatchObject({ table: { rules: [], unreadable: [] }, source: 'file' });
});

test('once the store holds a table, a changed file records nothing and warns that it differs', async () => {
  const { log, stored } = await withStore(
    Effect.gen(function* () {
      yield* setUpPolicy(asksForNotes);
      yield* setUpPolicy(deniesNotes);
      return { log: yield* policyLog, stored: yield* inForce };
    }),
  );

  expect(log).toHaveLength(1);
  expect(stored.tableId).toBe(policyInForce(readPolicy(asksForNotes)).id);
  expect(warnings()).toEqual([policyFileDiffers]);
  expect(policyFileDiffers).toBe(
    "The policy section of the configuration file differs from the Policy in the Thread store, which Odin uses. Edit the Policy in Settings; Odin reads the file's policy section only to set up a new Thread store.",
  );
});

test('matching or absent file rules cause no mismatch warning', async () => {
  const log = await withStore(
    Effect.gen(function* () {
      yield* setUpPolicy(asksForNotes);
      yield* setUpPolicy(asksForNotes);
      yield* setUpPolicy(undefined);
      return yield* policyLog;
    }),
  );

  expect(log).toHaveLength(1);
  expect(warnings()).toEqual([]);
});

test('startup warns for the Workspace rules in force, including edits after setup', async () => {
  const rule = { tool: 'lab_send', workspace: 'sandbox', outcome: 'allow' };
  await withStore(setUpPolicy({ rules: [rule] }));
  expect(warnings()).toEqual([
    'Policy rule 1 names Workspace "sandbox". Odin cannot check the Workspace yet. This rule grants no access.',
  ]);
  const revision = (await withStore(inForce)).tableId;
  const saved = await withStore(savePolicy({ revision, rules: [{ ...rule, outcome: 'deny' }] }));
  warn.mockClear();
  await withStore(setUpPolicy(undefined));
  expect(await withStore(inForce)).toEqual(saved);
  expect(warnings()).toEqual([
    'Policy rule 1 names Workspace "sandbox". Odin cannot check the Workspace yet. Matching calls are denied everywhere.',
  ]);
});

test('an unreadable rule the file differs on counts as a difference', async () => {
  await withStore(
    Effect.gen(function* () {
      yield* setUpPolicy(asksForNotes);
      yield* setUpPolicy(withUnreadable);
    }),
  );

  expect(warnings()).toEqual([policyFileDiffers]);
});

test('each start warns of each stored rule it cannot read', async () => {
  await withStore(
    Effect.gen(function* () {
      yield* setUpPolicy(withUnreadable);
      yield* setUpPolicy(undefined);
    }),
  );

  expect(warnings()).toEqual([unreadableWarning, unreadableWarning]);
});

test('new default rows record the stored rules again, unreadable entries too, from the server', async () => {
  const stored = readPolicy(withUnreadable);
  const olderDefaults = { ...stored, defaults: defaultRows.slice(0, 2) };
  const older = policyInForce(olderDefaults);

  const log = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({
        _tag: 'RecordPolicyTable',
        tableId: older.id,
        table: older.table,
        source: 'file',
      });
      yield* setUpPolicy(undefined);
      yield* setUpPolicy(undefined);
      return yield* policyLog;
    }),
  );

  const current = policyInForce(stored);
  expect(log.map(({ source }) => source)).toEqual(['file', 'server']);
  expect(log[1]).toEqual({
    _tag: 'PolicyTableRecorded',
    tableId: current.id,
    table: { rules: stored.rules, unreadable: stored.unreadable, defaults: defaultRows },
    source: 'server',
  });
  expect(warnings()).toEqual([unreadableWarning, unreadableWarning]);
});

test('a table recorded at version 1 reads as the file’s, and replaying the log rebuilds the same table', async () => {
  // A store set up before the Policy page: its table event is version 1.
  const table = policyInForce(readPolicy(asksForNotes));
  const { stored, rebuilt, log } = await withStore(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const payload = JSON.stringify({
        _tag: 'PolicyTableRecorded',
        tableId: table.id,
        table: table.table,
      });
      yield* sql`
        INSERT INTO events (event_id, stream_id, stream_version, type, version, recorded_at, payload)
        VALUES ('e1', 'policy', 1, 'PolicyTableRecorded', 1, '2026-12-01T00:00:00.000Z', ${payload})
      `;
      const store = yield* ThreadStore;
      yield* store.rebuildProjections;
      const stored = yield* inForce;
      const rebuilt = policyInForce(stored.table);
      // The same file at the next start matches the stored table.
      yield* setUpPolicy(asksForNotes);
      return { stored, rebuilt, log: yield* policyLog };
    }),
  );

  expect(stored).toEqual({
    tableId: table.id,
    table: table.table,
    source: 'file',
    recordedAt: '2026-12-01T00:00:00.000Z',
  });
  expect(rebuilt.id).toBe(table.id);
  expect(log).toHaveLength(1);
  expect(warnings()).toEqual([]);
});

// ---- Saving from the Policy page

/** Sets the store up from `section` and answers the id of the table in force. */
const setUp = (section: Schema.Json) =>
  Effect.andThen(
    setUpPolicy(section),
    Effect.map(inForce, ({ tableId }) => tableId),
  );

test('a save records the owner’s rules under the server’s default rows, from the owner', async () => {
  const { saved, log } = await withStore(
    Effect.gen(function* () {
      const revision = yield* setUp(asksForNotes);
      const saved = yield* savePolicy({ revision, rules: deniesNotes.rules });
      return { saved, log: yield* policyLog };
    }),
  );

  const expected = policyInForce(readPolicy(deniesNotes));
  expect(saved).toMatchObject({ tableId: expected.id, table: expected.table, source: 'owner' });
  expect(log.at(-1)).toEqual({
    _tag: 'PolicyTableRecorded',
    tableId: expected.id,
    table: expected.table,
    source: 'owner',
  });
});

test('a save from a table that is no longer in force is refused, and the newer table stays', async () => {
  const { exit, stored } = await withStore(
    Effect.gen(function* () {
      const first = yield* setUp(asksForNotes);
      yield* savePolicy({ revision: first, rules: deniesNotes.rules });
      const exit = yield* Effect.exit(savePolicy({ revision: first, rules: [] }));
      return { exit, stored: yield* inForce };
    }),
  );

  expect(exit).toEqual(
    Exit.fail(expect.objectContaining({ _tag: 'PolicySaveRefused', refusal: { kind: 'stale' } })),
  );
  expect(stored.tableId).toBe(policyInForce(readPolicy(deniesNotes)).id);
});

test('a save with a rule it cannot read is refused whole, naming the rule and what is wrong', async () => {
  const { exit, log } = await withStore(
    Effect.gen(function* () {
      const revision = yield* setUp(asksForNotes);
      const exit = yield* Effect.exit(
        savePolicy({
          revision,
          rules: [{ tool: 'send_note', outcome: 'deny' }, { tool: 'send_note' }],
        }),
      );
      return { exit, log: yield* policyLog };
    }),
  );

  expect(exit).toEqual(
    Exit.fail(
      expect.objectContaining({
        _tag: 'PolicySaveRefused',
        refusal: {
          kind: 'unreadable',
          rule: 2,
          problem: 'has no outcome: write allow, review, ask or deny',
        },
        message:
          'Rule 2 cannot be read: it has no outcome: write allow, review, ask or deny. Nothing was saved.',
      }),
    ),
  );
  expect(log).toHaveLength(1);
});

test('a save with the rules already in force records nothing', async () => {
  const { saved, log } = await withStore(
    Effect.gen(function* () {
      const revision = yield* setUp(asksForNotes);
      const saved = yield* savePolicy({ revision, rules: asksForNotes.rules });
      return { saved, log: yield* policyLog };
    }),
  );

  expect(log).toHaveLength(1);
  expect(saved).toMatchObject({ source: 'file' });
});

test('a save that only removes an unreadable entry records a new table', async () => {
  const { saved, log } = await withStore(
    Effect.gen(function* () {
      const revision = yield* setUp(withUnreadable);
      const saved = yield* savePolicy({ revision, rules: asksForNotes.rules });
      return { saved, log: yield* policyLog };
    }),
  );

  expect(log.map(({ source }) => source)).toEqual(['file', 'owner']);
  expect(saved.table.unreadable).toEqual([]);
  expect(saved.tableId).toBe(policyInForce(readPolicy(asksForNotes)).id);
});

// ---- The Judge's latest verdicts, for the Policy page

/**
 * The owner's Run `runId` on Thread `threadId` of Agent `agentName`, whose
 * reply made `count` consequential calls that the Judge reviewed in turn:
 * call `n` gets the verdict ask with the reason `Judged n`.
 */
const judgedOwnerCalls = ({
  threadId,
  agentName = 'Odin',
  count = 1,
}: {
  readonly threadId: string;
  readonly agentName?: string;
  readonly count?: number;
}) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runId = `${threadId}-r1`;
    const calls = Array.from({ length: count }, (_, index) => `${threadId}-c${index + 1}`);
    yield* store.executeAll([
      { _tag: 'OpenThread', threadId, agentName },
      {
        _tag: 'ReceiveInput',
        threadId,
        inputId: `${threadId}-i1`,
        principal: owner,
        input: { kind: 'chat', text: 'Send the notes.' },
      },
      { _tag: 'StartRun', threadId, runId, inputId: `${threadId}-i1`, inForce: runInForce },
      {
        _tag: 'RecordAssistantMessage',
        runId,
        step: 1,
        modelCallId: `${runId}-m1`,
        messageId: `${runId}-a1`,
        text: '',
        toolCalls: calls.map((id) => ({ id, name: 'send_note', arguments: '{}' })),
      },
    ]);
    for (const [index, toolCallId] of calls.entries()) {
      yield* store.executeAll([
        {
          _tag: 'DecideToolCall',
          runId,
          toolCallId,
          toolClass: 'consequential',
          principal: owner,
          outcome: 'review',
          rule: { source: 'default', row: 'owner-consequential' },
          tableId: defaultPolicy.id,
          raisedForUnreadableRule: false,
        },
        {
          _tag: 'RecordJudgeVerdict',
          runId,
          toolCallId,
          verdict: 'ask',
          reason: `Judged ${index + 1}`,
          failure: null,
          modelCallId: `${toolCallId}-judge`,
        },
      ]);
    }
  });

test('the latest Judge verdicts name each call, its Principal and where it was made, newest first', async () => {
  const { tool } = countingTool('fleet_tag', 'reversible-scoped');
  const { judge } = standInJudge([judgeAnswer('run', 'Apply the tag.')]);
  const { scheduler } = testScheduler({
    tools: [tool],
    judge,
    replies: [{ toolCalls: [{ id: 'p1', name: tool.name, arguments: '{}' }] }, { text: 'Tagged.' }],
  });

  const verdicts = await withStore(
    at(
      '2027-01-04T05:00:00.000Z',
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* recordPolicy(defaultPolicy);
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* store.execute({ _tag: 'ConfigureAgent', agent: otherAgent });
        yield* judgedOwnerCalls({ threadId: 't1' });
        // Another Agent's verdict is never the hosted Agent's.
        yield* judgedOwnerCalls({ threadId: 'elsewhere', agentName: otherAgent.name });
        yield* createSchedule({
          scheduleId: 'brief',
          agentName: 'Odin',
          definition: {
            name: 'Morning brief',
            instructions: 'Tag the hosts.',
            rule: { kind: 'calendar', timeZone: 'UTC', at: ['06:00'], on: { kind: 'daily' } },
            work: { kind: 'agent' },
            reporting: 'every-result',
            maxActive: 1,
            missed: 'latest',
            access: { tools: [tool.name], history: false, memory: false, ownExecutions: false },
            destination: { kind: 'thread', threadId: 't1' },
          },
        });
        yield* setTime('2027-01-04T06:00:00.000Z');
        yield* scheduler.tick('Odin');
        return yield* store.judgeVerdicts({ agentName: 'Odin' });
      }),
    ),
  );

  expect(verdicts).toEqual([
    {
      at: '2027-01-04T06:00:00.000Z',
      tool: 'fleet_tag',
      toolClass: 'reversible-scoped',
      verdict: 'run',
      reason: 'Apply the tag.',
      failure: null,
      principal: { schedule: 'brief' },
      scheduleId: 'brief',
      executionId: 'x1',
    },
    {
      at: '2027-01-04T05:00:00.000Z',
      tool: 'send_note',
      toolClass: 'consequential',
      verdict: 'ask',
      reason: 'Judged 1',
      failure: null,
      principal: 'owner',
      threadId: 't1',
    },
  ]);
});

test('the latest Judge verdicts are the 20 newest', async () => {
  const verdicts = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* recordPolicy(defaultPolicy);
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* judgedOwnerCalls({ threadId: 't1', count: 21 });
      return yield* store.judgeVerdicts({ agentName: 'Odin' });
    }),
  );

  expect(verdicts.map(({ reason }) => reason)).toEqual(
    Array.from({ length: 20 }, (_, index) => `Judged ${21 - index}`),
  );
});
