// Advance approval of a Schedule's fixed action, with a
// bounded, script-backed tool that enforces its version, on a local MCP
// stand-in. The scheduler invokes the approved call once per firing with no
// prompt; nothing else can use the approval.
import { readdirSync } from 'node:fs';
import { Effect, Option, Schema } from 'effect';
import { afterEach, expect, test } from 'vite-plus/test';
import { answerApproval } from '../src/thread-store/approvals.ts';
import { defaultPolicy, policyInForce, readPolicy } from '../src/policy.ts';
import {
  createSchedule,
  editSchedule,
  grantAdvanceApproval,
  revokeAdvanceApproval,
} from '../src/schedules/operations.ts';
import type { ScheduleDefinition } from '../src/schedules/model.ts';
import { makeScheduler } from '../src/schedules/scheduler.ts';
import { savePolicy } from '../src/thread-store/policy-in-force.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, tempStoreRunner } from './fixtures.ts';
import { startPruneServer } from './fixtures/prune-server.ts';
import type { PruneServer } from './fixtures/prune-server.ts';
import { at, executionIds, readBack, setTime } from './fixtures/scheduler.ts';
import { judgeAnswer, standInJudge } from './fixtures/stand-in-judge.ts';
import { recordPolicy } from './fixtures/test-tools.ts';

/** A Judge request as sent: its messages, each with its text. */
const JudgeRequest = Schema.Struct({
  messages: Schema.Array(Schema.Struct({ content: Schema.String })),
});
import type { PolicyInForce } from '../src/policy.ts';
import type { Judge } from '../src/judge.ts';

const withStore = tempStoreRunner();
const servers: Array<PruneServer> = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.close();
  }
});

async function pruneServer(toolClass?: 'read' | 'reversible-scoped' | 'consequential') {
  const server = await startPruneServer(toolClass);
  servers.push(server);
  return server;
}

const action = { tool: 'fleet_prune', arguments: { keep: 7 } };
const approval = { ...action, version: '2' };

/** A nightly prune that reports directly, every 90 minutes from 06:00. */
const nightlyPrune: Omit<ScheduleDefinition, 'destination'> = {
  name: 'Prune reports',
  instructions: '',
  rule: { kind: 'interval', minutes: 90, from: '2027-01-04T06:00:00.000Z' },
  work: { kind: 'action', action, report: 'direct' },
  reporting: 'every-result',
  maxActive: 1,
  missed: 'latest',
  access: { tools: [], history: false, memory: false, ownExecutions: false },
};

function schedulerFor(
  server: PruneServer,
  {
    policy,
    judge,
    newId = executionIds(),
  }: { policy?: PolicyInForce; judge?: Judge; newId?: () => string } = {},
) {
  const scheduler = makeScheduler({
    ...(judge !== undefined && { judge }),
    model: Effect.succeed(undefined),
    tools: Effect.map(server.pool.tools, ({ tools }) => tools),
    inForce: Effect.succeed(inForce),
    newId,
  });
  // The scheduler's Runs decide under the store's table, recorded before each tick.
  return {
    ...scheduler,
    tick: (agentName: string) =>
      Effect.andThen(recordPolicy(policy ?? defaultPolicy), scheduler.tick(agentName)),
  };
}

/** The Agent, and the prune Schedule `scheduleId` with `definition`, approved when `approved`. */
const setUp = ({
  scheduleId = 'prune',
  approved = true,
  definition = nightlyPrune,
  threadId = `${scheduleId}-thread`,
}: {
  scheduleId?: string;
  approved?: boolean;
  definition?: Omit<ScheduleDefinition, 'destination'>;
  threadId?: string;
} = {}) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* createSchedule({
      scheduleId,
      agentName: 'Odin',
      definition: { ...definition, destination: { kind: 'dedicated', threadId } },
    });
    if (approved) {
      yield* grantAdvanceApproval(scheduleId, approval);
    }
  });

const files = (server: PruneServer) => readdirSync(server.directory).toSorted();

test('the approved action runs once per firing with no prompt, and a firing with nothing to prune says so', async () => {
  const server = await pruneServer();
  server.seed('old-1.log', 'old-2.log', 'keep.log');
  const scheduler = schedulerFor(server);
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        yield* setTime('2027-01-04T09:00:00.000Z');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return {
          ...(yield* readBack('x2', 'prune-thread')),
          approvals: yield* store.approvals('x1'),
          decided: yield* store.runToolCalls('x1'),
        };
      }),
    ),
  );
  expect(server.ran).toEqual(['2', '2']);
  expect(files(server)).toEqual(['keep.log']);
  expect(result.approvals).toEqual([]);
  expect(result.decided).toMatchObject([{ decision: 'allow', advanceApproval: approval }]);
  expect(result.reports.map(({ text }) => text)).toEqual([
    'Removed 2 old files.',
    'Removed 0 old files.',
  ]);
});

test('without an approval the consequential action waits for the owner, who can approve it from a quiet Schedule', async () => {
  const server = await pruneServer();
  server.seed('old-1.log');
  const scheduler = schedulerFor(server);
  const waiting = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp({
          approved: false,
          definition: { ...nightlyPrune, reporting: 'findings-and-failures' },
        });
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return { approvals: yield* store.approvals('x1'), run: yield* store.run('x1') };
      }),
    ),
  );
  expect(server.ran).toEqual([]);
  expect(Option.getOrThrow(waiting.run).status).toBe('waiting');
  expect(waiting.approvals).toMatchObject([
    {
      threadId: 'x1',
      toolName: 'fleet_prune',
      why: { source: 'policy', rule: { source: 'default', row: 'schedule-consequential' } },
    },
  ]);
  const approvalId = waiting.approvals[0].id;
  const answered = await withStore(
    at(
      '2027-01-04T08:00:00.000Z',
      Effect.gen(function* () {
        const continued = yield* answerApproval({
          approvalId,
          answer: 'approved',
          principal: { kind: 'owner' },
          inForce,
          newLiveOutputId: () => 'live-2',
        });
        expect(Option.isSome(continued)).toBe(true);
        yield* schedulerFor(server).drive('x1');
        const store = yield* ThreadStore;
        return {
          ...(yield* readBack('x1', 'prune-thread')),
          approvals: yield* store.approvals('x1'),
        };
      }),
    ),
  );
  expect(server.ran).toEqual(['2']);
  expect(Option.getOrThrow(answered.execution)).toMatchObject({ outcome: 'reported' });
  expect(answered.approvals[0].state).toMatchObject({
    kind: 'answered',
    answer: 'approved',
    answeredAt: '2027-01-04T08:00:00.000Z',
  });
  expect(answered.reports.map(({ text }) => text)).toEqual(['Removed 1 old files.']);
});

test('a changed version, a changed argument or another Schedule cannot use the approval', async () => {
  const server = await pruneServer();
  server.seed('old-1.log');
  const ids = executionIds();
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setUp({ scheduleId: 'copycat', approved: false });
        const store = yield* ThreadStore;
        // The tool changed what it does: version 3 needs fresh approval.
        server.versions.listed = '3';
        server.versions.enforced = '3';
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* schedulerFor(server, { newId: ids }).tick('Odin');
        const versionChanged = yield* store.approvals('x1');
        const copycat = yield* store.approvals('x2');
        // Back to version 2, but the owner edits the arguments.
        server.versions.listed = '2';
        server.versions.enforced = '2';
        const edited = yield* editSchedule('prune', (current) => ({
          ...current,
          work: { kind: 'action', action: { ...action, arguments: { keep: 1 } }, report: 'direct' },
          maxActive: 2,
        }));
        yield* setTime('2027-01-04T09:00:00.000Z');
        yield* schedulerFor(server, { newId: ids }).tick('Odin');
        return {
          versionChanged,
          copycat,
          editedApproval: edited.approval,
          argumentChanged: yield* store.approvals('x3'),
        };
      }),
    ),
  );
  expect(server.ran).toEqual([]);
  expect(result.versionChanged).toHaveLength(1);
  expect(result.copycat).toHaveLength(1);
  expect(result.editedApproval).toBe(null);
  expect(result.argumentChanged).toHaveLength(1);
  expect(files(server)).toEqual(['old-1.log']);
});

test('a tool whose enforced version changed after it was listed refuses the old approval before acting', async () => {
  const server = await pruneServer();
  server.seed('old-1.log');
  server.versions.enforced = '3';
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* schedulerFor(server).tick('Odin');
        return yield* readBack('x1', 'prune-thread');
      }),
    ),
  );
  expect(server.refused).toEqual(['2']);
  expect(server.ran).toEqual([]);
  expect(files(server)).toEqual(['old-1.log']);
  expect(Option.getOrThrow(result.execution).outcome).toBe('failed');
  expect(result.reports[0]?.text).toMatch(/Refused: this is version 3, not 2/);
});

test('a tool that enforces no version follows ordinary Policy even with an approval on record', async () => {
  const server = await pruneServer();
  server.versions.listed = undefined;
  server.seed('old-1.log');
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* schedulerFor(server).tick('Odin');
        const store = yield* ThreadStore;
        return yield* store.approvals('x1');
      }),
    ),
  );
  expect(server.ran).toEqual([]);
  expect(result).toHaveLength(1);
});

test('an unreadable Policy rule forces a live ask even for an approved call whose default already asked', async () => {
  const server = await pruneServer();
  server.seed('old-1.log');
  const policy = policyInForce(
    readPolicy({ rules: [{ toolClass: 'nonsense', outcome: 'allow' }] }),
  );
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* schedulerFor(server, { policy }).tick('Odin');
        const store = yield* ThreadStore;
        return { approvals: yield* store.approvals('x1'), calls: yield* store.runToolCalls('x1') };
      }),
    ),
  );
  expect(server.ran).toEqual([]);
  expect(result.approvals).toMatchObject([
    { why: { source: 'policy', raisedForUnreadableRule: true } },
  ]);
  expect(result.calls).toMatchObject([{ decision: 'ask', advanceApproval: null }]);
});

test('an explicit review rule sends the call to the Judge, which sees the approved scope', async () => {
  const server = await pruneServer();
  server.seed('old-1.log');
  const policy = policyInForce(readPolicy({ rules: [{ tool: 'fleet_prune', outcome: 'review' }] }));
  const judge = standInJudge([judgeAnswer('run', 'This is the approved prune.')]);
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* schedulerFor(server, { policy, judge: judge.judge }).tick('Odin');
        const store = yield* ThreadStore;
        const [call] = (yield* store.modelCalls('x1')).filter(({ purpose }) => purpose === 'judge');
        return Option.getOrThrow(yield* store.contextRequest(call.id));
      }),
    ),
  );
  expect(server.ran).toEqual(['2']);
  const { messages } = Schema.decodeUnknownSync(Schema.fromJsonString(JudgeRequest))(result);
  const sent: unknown = JSON.parse(messages.at(-1)?.content ?? '');
  expect(sent).toMatchObject({
    principal: { kind: 'schedule' },
    approvedAction: { tool: 'fleet_prune', arguments: '{"keep":7}', version: '2' },
    ownerMessages: [],
  });
});

test('Workspace review keeps the approved version even after the Judge lets a fixed call run', async () => {
  const server = await pruneServer();
  server.seed('old-1.log');
  const policy = policyInForce(
    readPolicy({ rules: [{ workspace: 'lab', tool: 'fleet_prune', outcome: 'review' }] }),
  );
  const judge = standInJudge([judgeAnswer('run', 'Reviewed the approved action.')], {
    onRequest: () => {
      server.versions.enforced = '3';
    },
  });
  const calls = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* schedulerFor(server, { policy, judge: judge.judge }).tick('Odin');
        return yield* (yield* ThreadStore).runToolCalls('x1');
      }),
    ),
  );
  expect(server.ran).toEqual([]);
  expect(server.refused).toEqual(['2']);
  expect(files(server)).toEqual(['old-1.log']);
  expect(calls).toMatchObject([{ decision: 'review', verdict: 'run', advanceApproval: approval }]);
});

/** Commit one owner edit just before each attempted Judge verdict and tool start. */
function editBeforeStart(
  store: typeof ThreadStore.Service,
  ...edits: Array<Effect.Effect<unknown, unknown, ThreadStore>>
) {
  return Effect.provideService(ThreadStore, {
    ...store,
    endModelCall: (call, commands) =>
      Effect.gen(function* () {
        if (commands.some((command) => command._tag === 'StartToolCall')) {
          const edit = edits.shift();
          if (edit) {
            yield* edit.pipe(Effect.provideService(ThreadStore, store), Effect.orDie);
          }
        }
        return yield* store.endModelCall(call, commands);
      }),
  });
}

test.each(['revoke', 'replace'])(
  'a Workspace review cannot use an approval changed before the decision commits (%s)',
  async (change) => {
    const server = await pruneServer();
    server.seed('old-1.log');
    const policy = policyInForce(
      readPolicy({ rules: [{ workspace: 'lab', tool: 'fleet_prune', outcome: 'review' }] }),
    );
    const { judge } = standInJudge([judgeAnswer('run', 'This action was approved.')]);
    const result = await withStore(
      at(
        '2027-01-04T06:00:00.000Z',
        Effect.gen(function* () {
          yield* setUp();
          yield* setTime('2027-01-04T07:30:00.000Z');
          const store = yield* ThreadStore;
          const edit =
            change === 'revoke'
              ? revokeAdvanceApproval('prune')
              : grantAdvanceApproval('prune', { ...approval, version: '3' });
          yield* schedulerFor(server, { policy, judge })
            .tick('Odin')
            .pipe(editBeforeStart(store, edit));
          return {
            calls: yield* store.runToolCalls('x1'),
            approvals: yield* store.approvals('x1'),
            events: (yield* store.events).map(({ event }) => event._tag),
          };
        }),
      ),
    );
    expect(server.ran).toEqual([]);
    expect(result.events).not.toContain('ToolCallStarted');
    expect(result.calls).toMatchObject([{ decision: 'ask', verdict: null, advanceApproval: null }]);
    expect(result.approvals).toMatchObject([
      { why: { source: 'policy', rule: { source: 'default', row: 'schedule-consequential' } } },
    ]);
  },
);

test('a Policy retry cannot reuse the Judge’s verdict after the approval it saw is withdrawn', async () => {
  const server = await pruneServer('reversible-scoped');
  const policy = policyInForce(
    readPolicy({ rules: [{ workspace: 'lab', tool: 'fleet_prune', outcome: 'review' }] }),
  );
  const { judge } = standInJudge([
    judgeAnswer('run', 'This action was approved.'),
    judgeAnswer('ask', 'The approval is gone.'),
  ]);
  const result = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* setUp();
        yield* setTime('2027-01-04T07:30:00.000Z');
        const store = yield* ThreadStore;
        // The first retry still requires review, now independently of the default.
        const explicitReview = savePolicy({
          revision: policy.id,
          rules: [{ tool: 'fleet_prune', outcome: 'review' }],
        });
        yield* schedulerFor(server, { policy, judge })
          .tick('Odin')
          .pipe(editBeforeStart(store, explicitReview, revokeAdvanceApproval('prune')));
        const reviews = (yield* store.modelCalls('x1')).filter((call) => call.purpose === 'judge');
        const requests = yield* Effect.forEach(reviews, ({ id }) => store.contextRequest(id));
        const verdicts = (yield* store.events).flatMap(({ event }) =>
          event._tag === 'JudgeVerdictRecorded' ? [event] : [],
        );
        return { reviews, requests, verdicts };
      }),
    ),
  );
  expect(server.ran).toEqual([]);
  const evidence = result.requests.map((request) => {
    const { messages } = Schema.decodeUnknownSync(Schema.fromJsonString(JudgeRequest))(
      Option.getOrThrow(request),
    );
    const sent: unknown = JSON.parse(messages.at(-1)?.content ?? '');
    return sent;
  });
  expect(evidence).toHaveLength(2);
  expect(evidence[0]).toHaveProperty('approvedAction.version', '2');
  expect(evidence[1]).not.toHaveProperty('approvedAction');
  expect(result.verdicts).toMatchObject([{ verdict: 'ask', modelCallId: result.reviews[1].id }]);
});
