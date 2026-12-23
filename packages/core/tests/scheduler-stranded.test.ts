// What one brief store failure costs a Schedule: nothing the next look does
// not pick up. An execution left with no driver goes on from its recorded
// progress, with no restart, and a write whose result was lost is reported as
// unknown and never repeated.
import { Deferred, Effect, Fiber, Option, Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import { policyInForce, readPolicy } from '../src/policy.ts';
import { createSchedule } from '../src/schedules/operations.ts';
import type { ScheduleDefinition } from '../src/schedules/model.ts';
import type { DrivenExecutions } from '../src/schedules/scheduler.ts';
import { answerApproval } from '../src/thread-store/approvals.ts';
import { StoreError, ThreadStore } from '../src/thread-store/store.ts';
import { defineTool } from '../src/tools.ts';
import { agent, inForce, tempStoreRunner } from './fixtures.ts';
import { at, countingTool, readBack, setTime, testScheduler } from './fixtures/scheduler.ts';

const withStore = tempStoreRunner();

type Store = typeof ThreadStore.Service;

const check = (
  tool: string,
  definition: Partial<Omit<ScheduleDefinition, 'destination'>> = {},
): Omit<ScheduleDefinition, 'destination'> => ({
  name: 'Check',
  instructions: '',
  rule: { kind: 'interval', minutes: 90, from: '2027-01-04T06:00:00.000Z' },
  work: { kind: 'action', action: { tool, arguments: {} }, report: 'direct' },
  reporting: 'every-result',
  maxActive: 1,
  missed: 'latest',
  access: { tools: [], history: false, memory: false, ownExecutions: false },
  ...definition,
});

const configured = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.execute({ _tag: 'OpenThread', threadId: 'shared', agentName: 'Odin' });
});

const scheduleOn = (scheduleId: string, definition: Omit<ScheduleDefinition, 'destination'>) =>
  createSchedule({
    scheduleId,
    agentName: 'Odin',
    definition: { ...definition, destination: { kind: 'thread', threadId: 'shared' } },
  });

const lost = new StoreError({ message: 'The store was briefly unavailable.' });

/** Runs `program` on the store with `broken` in place of some of its operations, and lets it fail. */
const during = <A, E>(
  broken: (store: Store) => Partial<Store>,
  program: Effect.Effect<A, E, ThreadStore>,
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return yield* Effect.exit(
      program.pipe(Effect.provideService(ThreadStore, { ...store, ...broken(store) })),
    );
  });

test('a claim that fails partway leaves no execution behind: each one runs and reports once', async () => {
  const { tool, calls } = countingTool('fleet_df', 'read', () => 'ok');
  const { scheduler } = testScheduler({ tools: [tool] });
  const reports = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        yield* scheduleOn('first', check(tool.name));
        yield* scheduleOn('second', check(tool.name));
        yield* setTime('2027-01-04T07:30:00.000Z');
        let claims = 0;
        yield* during(
          (store) => ({
            executeAll: (commands) =>
              commands.some(({ _tag }) => _tag === 'StartExecution') && ++claims === 2
                ? Effect.fail(lost)
                : store.executeAll(commands),
          }),
          scheduler.tick('Odin'),
        );
        expect(claims).toBe(2);
        yield* scheduler.tick('Odin');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        expect(yield* store.activeExecutions).toEqual([]);
        return (yield* readBack('x1', 'shared')).reports;
      }),
    ),
  );
  expect(calls).toHaveLength(2);
  expect(new Set(reports.map(({ report }) => report?.scheduleId))).toEqual(
    new Set(['first', 'second']),
  );
  expect(reports).toHaveLength(2);
});

test('an execution whose driver could not read it runs at the next look', async () => {
  const { tool, calls } = countingTool('fleet_df', 'read', () => 'ok');
  const { scheduler } = testScheduler({ tools: [tool] });
  const { execution, reports } = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        yield* scheduleOn('check', check(tool.name));
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* scheduler.claim('Odin');
        const failed = yield* during(
          () => ({ execution: () => Effect.fail(lost) }),
          scheduler.drive('x1'),
        );
        expect(failed._tag).toBe('Failure');
        yield* scheduler.tick('Odin');
        yield* scheduler.tick('Odin');
        return yield* readBack('x1', 'shared');
      }),
    ),
  );
  expect(calls).toHaveLength(1);
  expect(Option.getOrThrow(execution).outcome).toBe('reported');
  expect(reports.map(({ text }) => text)).toEqual(['ok']);
});

/** Claims the 07:30 firing of a Schedule whose fixed action asks the owner, and drives it until it waits. */
const waitingForOwner = (scheduler: ReturnType<typeof testScheduler>['scheduler'], tool: string) =>
  Effect.gen(function* () {
    yield* configured;
    yield* scheduleOn('restart', check(tool));
    yield* setTime('2027-01-04T07:30:00.000Z');
    yield* scheduler.tick('Odin');
    const store = yield* ThreadStore;
    const [approval] = yield* store.approvals('x1');
    return answerApproval({
      approvalId: approval.id,
      answer: 'approved',
      principal: { kind: 'owner' },
      inForce,
      newLiveOutputId: () => 'continued',
    });
  });

test('an answer that commits while settlement fails stands, and the approved call runs once', async () => {
  const { tool, calls } = countingTool('fleet_restart', 'consequential', () => 'restarted');
  const { scheduler } = testScheduler({ tools: [tool] });
  const { answer, back } = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        const approve = yield* waitingForOwner(scheduler, tool.name);
        // The driver settles the waiting execution. The owner's answer commits
        // and asks that driver for another pass, and then its read fails.
        const settling = yield* during(
          (store) => ({
            execution: () =>
              Effect.gen(function* () {
                yield* approve;
                yield* scheduler.drive('x1');
                return yield* Effect.fail(lost);
              }).pipe(
                Effect.provideService(ThreadStore, store),
                Effect.mapError(() => lost),
              ),
          }),
          scheduler.drive('x1'),
        );
        expect(settling._tag).toBe('Failure');
        expect(calls).toEqual([]);
        yield* scheduler.tick('Odin');
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        const [approval] = yield* store.approvals('x1');
        return { answer: approval.state, back: yield* readBack('x1', 'shared') };
      }),
    ),
  );
  expect(answer).toMatchObject({ kind: 'answered', answer: 'approved' });
  expect(calls).toHaveLength(1);
  expect(back.reports.map(({ text }) => text)).toEqual(['restarted']);
});

test('an execution that waits for the owner is left alone at every look', async () => {
  const { tool, calls } = countingTool('fleet_restart', 'consequential');
  const { scheduler } = testScheduler({ tools: [tool] });
  await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* waitingForOwner(scheduler, tool.name);
        const store = yield* ThreadStore;
        const before = yield* store.events;
        expect(yield* scheduler.undriven).toEqual([]);
        yield* scheduler.tick('Odin');
        expect(yield* store.events).toEqual(before);
      }),
    ),
  );
  expect(calls).toEqual([]);
});

test('an execution that another scheduler of the process is driving is left alone', async () => {
  const begun = Deferred.makeUnsafe<void>();
  const gate = Deferred.makeUnsafe<string>();
  let runs = 0;
  const slow = defineTool({
    name: 'fleet_slow',
    description: 'A slow check.',
    toolClass: 'read',
    input: Schema.Struct({}),
    run: () =>
      Effect.gen(function* () {
        runs += 1;
        yield* Deferred.succeed(begun, undefined);
        return yield* Deferred.await(gate);
      }),
    approval: () => ({ request: 'Run it?', approve: 'Run', deny: 'Don’t' }),
  });
  const driving: DrivenExecutions = new Map();
  const scheduler = () => testScheduler({ tools: [slow], driving }).scheduler;
  const reports = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        yield* scheduleOn('slow', check('fleet_slow'));
        yield* setTime('2027-01-04T07:30:00.000Z');
        const live = yield* Effect.forkChild(scheduler().tick('Odin'));
        yield* Deferred.await(begun);
        expect(yield* scheduler().undriven).toEqual([]);
        yield* scheduler().tick('Odin');
        yield* Deferred.succeed(gate, 'done');
        yield* Fiber.join(live);
        return (yield* readBack('x1', 'shared')).reports;
      }),
    ),
  );
  expect(runs).toBe(1);
  expect(reports.map(({ text }) => text)).toEqual(['done']);
});

/** A Policy that lets every call of `fleet_restart` run without asking. */
const allowed = policyInForce(readPolicy({ rules: [{ tool: 'fleet_restart', outcome: 'allow' }] }));

test.each([
  ['consequential', 1, 'unknown'],
  ['read', 2, 'reported'],
] as const)(
  'a store failure while a %s call runs loses its result: the action runs %i time(s) and is %s',
  async (toolClass, times, outcome) => {
    const { tool, calls } = countingTool('fleet_restart', toolClass, () => 'restarted');
    const { scheduler } = testScheduler({ tools: [tool], policy: allowed });
    const { execution, reports } = await withStore(
      at(
        '2027-01-04T06:00:00.000Z',
        Effect.gen(function* () {
          yield* configured;
          yield* scheduleOn('restart', check(tool.name));
          yield* setTime('2027-01-04T07:30:00.000Z');
          // From the call's start on, neither its result nor the Run's failure commits.
          yield* during(
            (store) => ({
              execute: (command) => (calls.length > 0 ? Effect.fail(lost) : store.execute(command)),
              executeAll: (commands) =>
                calls.length > 0 ? Effect.fail(lost) : store.executeAll(commands),
            }),
            scheduler.tick('Odin'),
          );
          const store = yield* ThreadStore;
          expect(Option.getOrThrow(yield* store.run('x1')).status).toBe('running');
          yield* scheduler.tick('Odin');
          yield* scheduler.tick('Odin');
          return yield* readBack('x1', 'shared');
        }),
      ),
    );
    expect(calls).toHaveLength(times);
    expect(Option.getOrThrow(execution).outcome).toBe(outcome);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.text).not.toMatch(/restarted while/);
  },
);

test('a write whose result was lost is still unknown when its tool is not listed at the next look', async () => {
  const { tool, calls } = countingTool('fleet_restart', 'consequential', () => 'restarted');
  const listed = testScheduler({ tools: [tool], policy: allowed }).scheduler;
  const unlisted = testScheduler({ tools: [], policy: allowed }).scheduler;
  const { execution, reports } = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        yield* scheduleOn('restart', check(tool.name));
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* during(
          (store) => ({
            executeAll: (commands) =>
              calls.length > 0 ? Effect.fail(lost) : store.executeAll(commands),
          }),
          listed.tick('Odin'),
        );
        // The restart took its own Connection down.
        yield* unlisted.tick('Odin');
        return yield* readBack('x1', 'shared');
      }),
    ),
  );
  expect(calls).toHaveLength(1);
  expect(Option.getOrThrow(execution).outcome).toBe('unknown');
  expect(reports.map(({ text }) => text)).toEqual([
    expect.stringMatching(/outcome is unknown.*did not run it again/),
  ]);
});

test('a final reply recorded before the store failed is the report, with no other Model call', async () => {
  const { tool, calls } = countingTool('fleet_restart', 'consequential', () => 'restarted');
  const restart = { toolCalls: [{ id: 'p', name: tool.name, arguments: '{}' }] };
  const { scheduler } = testScheduler({
    tools: [tool],
    policy: allowed,
    replies: [restart, { text: 'Restarted valhalla.' }, restart, { text: 'Restarted it again.' }],
  });
  const { modelCalls, reports } = await withStore(
    at(
      '2027-01-04T06:00:00.000Z',
      Effect.gen(function* () {
        yield* configured;
        yield* scheduleOn(
          'restart',
          check(tool.name, {
            work: { kind: 'agent' },
            instructions: 'Restart valhalla once.',
            access: { tools: [tool.name], history: false, memory: false, ownExecutions: false },
          }),
        );
        yield* setTime('2027-01-04T07:30:00.000Z');
        yield* during(
          (store) => ({
            executeAll: (commands) =>
              commands.some(({ _tag }) => _tag === 'CompleteRun' || _tag === 'FailRun')
                ? Effect.fail(lost)
                : store.executeAll(commands),
          }),
          scheduler.tick('Odin'),
        );
        yield* scheduler.tick('Odin');
        const store = yield* ThreadStore;
        return {
          modelCalls: yield* store.modelCalls('x1'),
          reports: (yield* readBack('x1', 'shared')).reports,
        };
      }),
    ),
  );
  expect(calls).toHaveLength(1);
  expect(modelCalls).toHaveLength(2);
  expect(reports.map(({ text }) => text)).toEqual(['Restarted valhalla.']);
});
