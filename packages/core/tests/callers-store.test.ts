import { Effect, Option } from 'effect';
import { expect, test } from 'vite-plus/test';
import type { CallerCommand } from '../src/callers/decide.ts';
import { defaultPolicy, policyInForce, readPolicy } from '../src/policy.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { tempStoreRunner } from './fixtures.ts';
import { recordPolicy } from './fixtures/test-tools.ts';

// Callers and their direct calls in the Thread store (docs/thread-store.md,
// "Callers").

const withStore = tempStoreRunner();
const name = 'mimir on asgard';
const served = ['search_history', 'list_threads', 'read_brief'];

const pair = (
  change: Partial<Extract<CallerCommand, { _tag: 'PairCaller' }>> = {},
): CallerCommand => ({
  _tag: 'PairCaller',
  name,
  keyHash: 'hash-1',
  tools: ['search_history'],
  replaces: null,
  served,
  ...change,
});

const decideCall = (
  change: Partial<Extract<CallerCommand, { _tag: 'DecideDirectCall' }>> = {},
): CallerCommand => ({
  _tag: 'DecideDirectCall',
  callId: 'call-1',
  keyHash: 'hash-1',
  tool: 'search_history',
  toolClass: 'read',
  arguments: '{"query":"red boat"}',
  outcome: 'allow',
  rule: { source: 'default', row: 'any-read' },
  tableId: defaultPolicy.id,
  raisedForUnreadableRule: false,
  ...change,
});

const end = (callId: string): CallerCommand => ({
  _tag: 'EndDirectCall',
  name,
  callId,
  outcome: 'returned',
  content: '',
  durationMs: 1,
});

const execute = (command: CallerCommand) =>
  Effect.flatMap(ThreadStore, (store) => store.execute(command));

/** The rule that refused `command`, or `accepted`. */
const refusal = (command: CallerCommand) =>
  execute(command).pipe(
    Effect.as('accepted'),
    Effect.catchTag('CommandRejected', ({ rule }) => Effect.succeed(rule)),
  );

const caller = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(store.callers, (callers) => callers.find((each) => each.name === name)),
);

test('a paired Caller is found by the hash of its key', async () => {
  const [found, unknown] = await withStore(
    Effect.gen(function* () {
      yield* execute(pair());
      const store = yield* ThreadStore;
      return [yield* store.callerByKey('hash-1'), yield* store.callerByKey('hash-2')];
    }),
  );
  expect(Option.getOrThrow(found)).toMatchObject({
    name,
    tools: ['search_history'],
    status: 'paired',
    lastCalledAt: null,
    revokedAt: null,
  });
  expect(Option.isNone(unknown)).toBe(true);
});

test.each([
  ['an empty name', { name: '' }, 'InvalidCallerName'],
  ['a name with a space at its end', { name: 'mimir ' }, 'InvalidCallerName'],
  ['a name on two lines', { name: 'mimir\nasgard' }, 'InvalidCallerName'],
  ['a name with an invisible character', { name: 'mi\u200Bmir' }, 'InvalidCallerName'],
  ['a name of 81 characters', { name: 'm'.repeat(81) }, 'InvalidCallerName'],
  ['a name of 80 characters', { name: 'm'.repeat(80) }, 'accepted'],
  ['no tool', { tools: [] }, 'InvalidCallerTools'],
  ['a tool Odin does not serve', { tools: ['rename_thread'] }, 'InvalidCallerTools'],
  ['a replacement of a Caller that does not exist', { replaces: 1 }, 'StaleCaller'],
])('pairing with %s', async (_what, change, expected) => {
  expect(await withStore(refusal(pair(change)))).toBe(expected);
});

test('pairing again replaces the key and tools of the same Caller, only when the owner was told so', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* execute(pair());
      const untold = yield* refusal(pair({ keyHash: 'hash-2' }));
      yield* execute(pair({ keyHash: 'hash-2', tools: ['list_threads'], replaces: 1 }));
      return {
        untold,
        old: yield* store.callerByKey('hash-1'),
        now: yield* store.callerByKey('hash-2'),
        count: (yield* store.callers).length,
      };
    }),
  );
  expect(result.untold).toBe('StaleCaller');
  expect(Option.isNone(result.old)).toBe(true);
  expect(Option.getOrThrow(result.now).tools).toEqual(['list_threads']);
  expect(result.count).toBe(1);
});

test('an approval of a Caller as it was before a change is refused, and changes nothing', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* execute(pair({ tools: ['search_history', 'list_threads'] }));
      yield* execute({
        _tag: 'SetCallerTools',
        name,
        revision: 1,
        tools: ['list_threads'],
        served,
      });
      // The page still showed both tools, or a Caller with no key.
      const narrowed = yield* refusal(
        pair({ keyHash: 'hash-2', tools: ['search_history', 'list_threads'], replaces: 1 }),
      );
      const { tools } = (yield* caller)!;
      yield* execute({ _tag: 'RevokeCallerKey', name });
      yield* execute(pair({ keyHash: 'hash-3', replaces: 3 }));
      const revived = yield* refusal(pair({ keyHash: 'hash-4', replaces: 3 }));
      return {
        narrowed,
        tools,
        revived,
        live: Option.isSome(yield* store.callerByKey('hash-3')),
      };
    }),
  );
  expect(result).toEqual({
    narrowed: 'StaleCaller',
    tools: ['list_threads'],
    revived: 'StaleCaller',
    live: true,
  });
});

test('a tool that is no longer served can stay with its Caller, and with no other', async () => {
  const onlyThreads = { served: ['list_threads'] };
  const result = await withStore(
    Effect.gen(function* () {
      yield* execute(pair({ tools: ['read_brief'] }));
      const again = yield* refusal(
        pair({ keyHash: 'hash-2', tools: ['read_brief'], replaces: 1, ...onlyThreads }),
      );
      const { revision } = (yield* caller)!;
      const kept = yield* refusal({
        _tag: 'SetCallerTools',
        name,
        revision,
        tools: ['read_brief', 'list_threads'],
        ...onlyThreads,
      });
      const other = yield* refusal(
        pair({ name: 'loom', keyHash: 'hash-3', tools: ['read_brief'], ...onlyThreads }),
      );
      return { again, kept, other };
    }),
  );
  expect(result).toEqual({ again: 'accepted', kept: 'accepted', other: 'InvalidCallerTools' });
});

test('a change of tools needs the revision the owner saw, a paired Caller and at least one tool', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const set = (revision: number, tools: ReadonlyArray<string>) =>
        ({ _tag: 'SetCallerTools', name, revision, tools, served }) as const;
      const unknown = yield* refusal(set(1, ['list_threads']));
      yield* execute(pair());
      const first = (yield* caller)!.revision;
      const empty = yield* refusal(set(first, []));
      const same = yield* store.execute(set(first, ['search_history']));
      yield* execute(set(first, ['list_threads', 'read_brief']));
      const stale = yield* refusal(set(first, ['search_history']));
      const { tools, revision } = (yield* caller)!;
      yield* execute({ _tag: 'RevokeCallerKey', name });
      return {
        unknown,
        empty,
        same,
        stale,
        tools,
        revoked: yield* refusal(set(revision + 1, ['search_history'])),
      };
    }),
  );
  expect(result).toEqual({
    unknown: 'CallerNotFound',
    empty: 'InvalidCallerTools',
    same: [],
    stale: 'StaleCaller',
    tools: ['list_threads', 'read_brief'],
    revoked: 'CallerRevoked',
  });
});

test('a revoked key finds no Caller, and pairing again brings the Caller back', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const unknown = yield* refusal({ _tag: 'RevokeCallerKey', name });
      yield* execute(pair());
      yield* execute({ _tag: 'RevokeCallerKey', name });
      const again = yield* execute({ _tag: 'RevokeCallerKey', name });
      const byKey = yield* store.callerByKey('hash-1');
      const revoked = yield* caller;
      const asNew = yield* refusal(pair({ keyHash: 'hash-2' }));
      yield* execute(pair({ keyHash: 'hash-2', replaces: 2 }));
      return { unknown, again, byKey, revoked, asNew, back: yield* caller };
    }),
  );
  expect(result.unknown).toBe('CallerNotFound');
  expect(result.again).toEqual([]);
  expect(Option.isNone(result.byKey)).toBe(true);
  expect(result.revoked).toMatchObject({ status: 'revoked', tools: ['search_history'] });
  expect(result.revoked?.revokedAt).not.toBeNull();
  expect(result.asNew).toBe('StaleCaller');
  expect(result.back).toMatchObject({ status: 'paired', revokedAt: null });
});

test('a direct call is recorded with its decision and result, and no change of revision', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* recordPolicy(defaultPolicy);
      yield* execute(pair());
      const { revision } = (yield* caller)!;
      yield* execute(decideCall());
      yield* execute({
        _tag: 'EndDirectCall',
        name,
        callId: 'call-1',
        outcome: 'returned',
        content: 'In the shed.',
        durationMs: 12,
      });
      yield* execute(decideCall({ callId: 'call-2', outcome: 'ask' }));
      const after = (yield* caller)!;
      return { calls: yield* store.directCalls(name), revision, after };
    }),
  );
  expect(result.calls).toMatchObject([
    { id: 'call-2', decision: 'ask', endedAt: null, outcome: null, content: null },
    {
      id: 'call-1',
      caller: name,
      tool: 'search_history',
      toolClass: 'read',
      arguments: '{"query":"red boat"}',
      decision: 'allow',
      rule: { source: 'default', row: 'any-read' },
      tableId: defaultPolicy.id,
      outcome: 'returned',
      content: 'In the shed.',
      durationMs: 12,
    },
  ]);
  expect(result.after.revision).toBe(result.revision);
  expect(result.after.lastCalledAt).toBe(result.calls[0]?.decidedAt);
});

test('a direct call is not decided for a stale key, tool or Policy table, or twice', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* recordPolicy(defaultPolicy);
      yield* execute(pair());
      const tool = yield* refusal(decideCall({ tool: 'list_threads' }));
      const key = yield* refusal(decideCall({ keyHash: 'hash-2' }));
      const accepted = yield* refusal(decideCall());
      const twice = yield* refusal(decideCall());
      yield* recordPolicy(policyInForce(readPolicy({ rules: [{ outcome: 'deny' }] })));
      const table = yield* refusal(decideCall({ callId: 'call-2' }));
      yield* execute({ _tag: 'RevokeCallerKey', name });
      const revoked = yield* refusal(decideCall({ callId: 'call-3' }));
      return { tool, key, accepted, twice, table, revoked };
    }),
  );
  expect(result).toEqual({
    tool: 'ToolNotGranted',
    key: 'CallerKeyUnknown',
    accepted: 'accepted',
    twice: 'DirectCallExists',
    table: 'PolicyTableNotRecorded',
    revoked: 'CallerKeyUnknown',
  });
});

test('only an allowed direct call that is open can end', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* recordPolicy(defaultPolicy);
      yield* execute(pair());
      yield* execute(decideCall());
      yield* execute(decideCall({ callId: 'refused', outcome: 'deny' }));
      return [
        yield* refusal(end('gone')),
        yield* refusal(end('refused')),
        yield* refusal(end('call-1')),
        yield* refusal(end('call-1')),
      ];
    }),
  );
  expect(result).toEqual([
    'DirectCallNotFound',
    'DirectCallNotAllowed',
    'accepted',
    'DirectCallEnded',
  ]);
});

test('Callers and their calls are the same after a rebuild from the log', async () => {
  const { before, after } = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* recordPolicy(defaultPolicy);
      yield* execute(pair());
      yield* execute(decideCall());
      yield* execute({
        _tag: 'EndDirectCall',
        name,
        callId: 'call-1',
        outcome: 'failed',
        content: 'No.',
        durationMs: 3,
      });
      yield* execute(decideCall({ callId: 'cut-off' }));
      yield* execute(pair({ name: 'loom', keyHash: 'hash-2' }));
      yield* execute({ _tag: 'RevokeCallerKey', name: 'loom' });
      yield* execute(pair({ keyHash: 'hash-3', tools: ['list_threads'], replaces: 1 }));
      const read = Effect.all({ callers: store.callers, calls: store.directCalls(name) });
      const live = yield* read;
      yield* store.rebuildProjections;
      return { before: live, after: yield* read };
    }),
  );
  expect(before.callers).toHaveLength(2);
  expect(before.calls).toHaveLength(2);
  expect(after).toEqual(before);
});
