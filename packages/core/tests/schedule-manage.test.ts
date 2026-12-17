// The Schedule operations the owner's UI and the Agent's Schedule tools
// share (ADR-0012): what a change would add to a Schedule's permissions,
// what the configured tools allow, and one transaction per change.
import { Effect, Exit, Option } from 'effect';
import { TestClock } from 'effect/testing';
import { expect, test } from 'vite-plus/test';
import {
  addedPermissions,
  advanceApprovalFor,
  catalogProblem,
  createManagedSchedule,
  editManagedSchedule,
  scopeOf,
} from '../src/schedules/manage.ts';
import type { ScheduleCatalog, ScheduleScope } from '../src/schedules/manage.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, tempStoreRunner } from './fixtures.ts';
import { diskCheck } from './fixtures/schedules.ts';

const withStore = tempStoreRunner();
const run = <A, E>(program: Effect.Effect<A, E, ThreadStore>) =>
  withStore(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse('2027-01-04T06:00:00.000Z'));
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      return yield* program;
    }).pipe(Effect.provide(TestClock.layer())),
  );

const catalog: ScheduleCatalog = [
  { name: 'fleet_disk_usage', title: 'Check disk usage', version: '3', connection: 'fleet' },
  { name: 'fleet_list_hosts', connection: 'fleet' },
  { name: 'reader_list_saved', title: 'List saved articles', connection: 'reader' },
];

const action = diskCheck.work.action;
const scope = (over: Partial<ScheduleScope> = {}): ScheduleScope => ({
  action,
  approval: null,
  access: diskCheck.access,
  destination: 'disk-thread',
  ...over,
});
const approval = { tool: 'fleet_disk_usage', arguments: { host: 'valhalla' }, version: '3' };

test('timing, concurrency, missed firings and reporting add no permission', () => {
  expect(addedPermissions(scope({ approval }), scope({ approval }))).toEqual([]);
  expect(addedPermissions(scope(), scope())).toEqual([]);
});

test('a new Schedule asks for every permission it starts with, together', () => {
  expect(
    addedPermissions(
      null,
      scope({
        access: { tools: ['reader_list_saved'], history: true, memory: true, ownExecutions: true },
        approval,
      }),
    ),
  ).toEqual([
    { kind: 'action', action, approval },
    { kind: 'tool', tool: 'reader_list_saved' },
    { kind: 'history', destination: 'disk-thread' },
    { kind: 'memory' },
    { kind: 'own-executions' },
  ]);
  expect(addedPermissions(null, scope({ action: null }))).toEqual([]);
});

test('naming a fixed action is a permission of its own, even for a read with no advance approval', () => {
  const read = { tool: 'fleet_list_hosts', arguments: {} };
  expect(addedPermissions(null, scope({ action: read }))).toEqual([
    { kind: 'action', action: read, approval: null },
  ]);
  // The fixed action grants the Agent nothing: its tool is not among the Agent's tools.
  expect(scope({ action: read }).access.tools).toEqual([]);
  expect(addedPermissions(scope({ action: null }), scope({ action: read }))).toEqual([
    { kind: 'action', action: read, approval: null },
  ]);
});

test('a changed tool, arguments or version needs fresh approval; a removed grant does not', () => {
  const before = scope({ approval, access: { ...diskCheck.access, tools: ['fleet_list_hosts'] } });
  for (const changed of [
    { ...approval, tool: 'fleet_prune' },
    { ...approval, arguments: { host: 'asgard' } },
    { ...approval, version: '4' },
  ]) {
    const changedAction = { tool: changed.tool, arguments: changed.arguments };
    expect(addedPermissions(before, scope({ action: changedAction, approval: changed }))).toEqual([
      { kind: 'action', action: changedAction, approval: changed },
    ]);
  }
  const otherArguments = { ...action, arguments: { host: 'asgard' } };
  expect(addedPermissions(before, scope({ action: otherArguments }))).toEqual([
    { kind: 'action', action: otherArguments, approval: null },
  ]);
  expect(addedPermissions(before, scope())).toEqual([]);
});

test('history for a new destination is a new permission, even when it was on for the old one', () => {
  const before = scope({ access: { ...diskCheck.access, history: true } });
  expect(addedPermissions(before, { ...before, destination: 'other-thread' })).toEqual([
    { kind: 'history', destination: 'other-thread' },
  ]);
});

test('a direct report grants the Agent nothing, so Agent reporting asks again for grants it kept', () => {
  const grants = { tools: ['reader_list_saved'], history: true, memory: true, ownExecutions: true };
  const direct = { ...diskCheck, destination: 'disk-thread', access: grants };
  const interpreted = { ...direct, work: { ...diskCheck.work, report: 'agent' as const } };
  expect(scopeOf({ definition: direct, approval: null }).access).toEqual(diskCheck.access);
  expect(
    addedPermissions(
      scopeOf({ definition: direct, approval: null }),
      scopeOf({ definition: interpreted, approval: null }),
    ),
  ).toEqual([
    { kind: 'tool', tool: 'reader_list_saved' },
    { kind: 'history', destination: 'disk-thread' },
    { kind: 'memory' },
    { kind: 'own-executions' },
  ]);
});

test('only a listed, versioned tool can be approved in advance', () => {
  expect(advanceApprovalFor(diskCheck.work, catalog)).toEqual(Option.some(approval));
  const unversioned = {
    ...diskCheck.work,
    action: { tool: 'fleet_list_hosts', arguments: {} },
  } as const;
  expect(advanceApprovalFor(unversioned, catalog)).toEqual(Option.none());
  expect(catalogProblem({ ...diskCheck, work: unversioned }, catalog, { approve: true })).toBe(
    'fleet_list_hosts enforces no version, so it can’t be approved in advance. It stays under your ordinary Policy.',
  );
});

test('an action whose tool is not available is explained and stays unset', () => {
  const missing = {
    ...diskCheck,
    work: { ...diskCheck.work, action: { tool: 'fleet_rotate_logs', arguments: {} } },
  } as const;
  expect(catalogProblem(missing, catalog, { approve: false })).toMatch(
    /^No tool named fleet_rotate_logs is available\. Odin can’t install or register a script yet/,
  );
  expect(
    catalogProblem(
      { ...diskCheck, access: { ...diskCheck.access, tools: ['mail_send'] } },
      catalog,
      { approve: false },
    ),
  ).toBe('No Connection lists a tool named mail_send, so it can’t be granted.');
});

test('a new Schedule and its advance approval are recorded together', async () => {
  const created = await run(
    createManagedSchedule({
      scheduleId: 'disk-check',
      agentName: 'Odin',
      definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
      approval,
    }),
  );
  expect(created).toMatchObject({ status: 'active', approval });
});

test('a move with a fresh history opt-in turns history on for the new destination', async () => {
  const edited = await run(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'OpenThread', threadId: 'other', agentName: 'Odin' });
      const created = yield* createManagedSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: {
          ...diskCheck,
          access: { ...diskCheck.access, history: true, memory: true },
          destination: { kind: 'dedicated', threadId: 'disk-thread' },
        },
        approval,
      });
      return yield* editManagedSchedule({
        scheduleId: 'disk-check',
        definition: {
          ...created.definition,
          destination: 'other',
          access: { ...created.definition.access, history: true },
        },
        approval,
        revision: created.revision,
      });
    }),
  );
  expect(edited.definition).toMatchObject({
    destination: 'other',
    access: { history: true, memory: true },
  });
  expect(edited.approval).toEqual(approval);
});

test('an edit with a stale revision changes nothing', async () => {
  const exit = await run(
    Effect.gen(function* () {
      const created = yield* createManagedSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
        approval: null,
      });
      yield* editManagedSchedule({
        scheduleId: 'disk-check',
        definition: { ...created.definition, maxActive: 3 },
        approval: null,
      });
      return yield* Effect.exit(
        editManagedSchedule({
          scheduleId: 'disk-check',
          definition: { ...created.definition, reporting: 'findings-and-failures' },
          approval: null,
          revision: created.revision,
        }),
      );
    }),
  );
  expect(Exit.isFailure(exit)).toBe(true);
});

test('a new approval replaces the old one when the version changed', async () => {
  const edited = await run(
    Effect.gen(function* () {
      const created = yield* createManagedSchedule({
        scheduleId: 'disk-check',
        agentName: 'Odin',
        definition: { ...diskCheck, destination: { kind: 'dedicated', threadId: 'disk-thread' } },
        approval,
      });
      return yield* editManagedSchedule({
        scheduleId: 'disk-check',
        definition: created.definition,
        approval: { ...approval, version: '4' },
      });
    }),
  );
  expect(edited.approval).toEqual({ ...approval, version: '4' });
});
