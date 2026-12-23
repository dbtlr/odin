import { createHash } from 'node:crypto';
import { Effect, Option } from 'effect';
import { TestClock } from 'effect/testing';
import { expect, test } from 'vite-plus/test';
import { hashOf, makePairing } from '../src/callers/pairing.ts';
import type { Pairing, PairingAnswer } from '../src/callers/pairing.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import type { StoreError } from '../src/thread-store/store.ts';
import type { CommandRejected } from '../src/thread-store/decider.ts';
import { tempStoreRunner } from './fixtures.ts';

// Pairing a Caller (docs/configuration.md, "Pair a Caller", and
// docs/thread-store.md, "Pairing requests").

const withStore = tempStoreRunner();
const name = 'mimir on asgard';
const served = ['search_history', 'list_threads'];

/** Runs `use` with a fresh pairing on a store, its clock under the test's control. */
const withPairing = <A>(
  use: (
    pairing: Pairing,
    store: typeof ThreadStore.Service,
  ) => Effect.Effect<A, CommandRejected | StoreError>,
) =>
  withStore(
    Effect.flatMap(ThreadStore, (store) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse('2026-12-23T16:10:00.000Z'));
        return yield* use(makePairing({ store, served }), store);
      }).pipe(Effect.provide(TestClock.layer())),
    ),
  );

const started = (pairing: Pairing, proposed = name) =>
  Effect.map(pairing.start(proposed), (answer) => {
    if (answer.kind !== 'started') {
      throw new Error(`Expected a started request, got ${answer.kind}`);
    }
    return answer;
  });

/** Approves the request that shows `code`, as the owner does after matching it. */
const approve = (
  pairing: Pairing,
  code: string,
  change: { name?: string; tools?: ReadonlyArray<string>; replaces?: number | null } = {},
) =>
  Effect.flatMap(pairing.waiting, (waiting) =>
    pairing.approve({
      id: waiting.find((request) => request.code === code)?.id ?? 'gone',
      name,
      tools: ['search_history'],
      replaces: null,
      ...change,
    }),
  );

/** The hash of the key a session collected. */
const keyHashOf = (answer: PairingAnswer) =>
  hashOf(answer.kind === 'paired' ? answer.key : 'no key');

/** The rule that refused `change`, or `accepted`. */
const refusal = <A>(change: Effect.Effect<A, CommandRejected | StoreError>) =>
  change.pipe(
    Effect.as('accepted'),
    Effect.catchTag('CommandRejected', ({ rule }) => Effect.succeed(rule)),
  );

test('a session collects the key once, after the owner approved its code', async () => {
  const result = await withPairing((pairing, store) =>
    Effect.gen(function* () {
      const { code, secret, expiresAt } = yield* started(pairing);
      const waiting = yield* pairing.waiting;
      const early = yield* pairing.collect(secret);
      yield* approve(pairing, code);
      const collected = yield* pairing.collect(secret);
      const again = yield* pairing.collect(secret);
      const key = collected.kind === 'paired' ? collected.key : '';
      const hash = createHash('sha256').update(key).digest('hex');
      return {
        code,
        expiresAt,
        waiting,
        early,
        collected,
        again,
        left: yield* pairing.waiting,
        caller: Option.getOrThrow(yield* store.callerByKey(hash)),
        log: JSON.stringify(yield* store.events),
        key,
        secret,
      };
    }),
  );
  expect(result.code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  expect(result.expiresAt).toBe('2026-12-23T16:20:00.000Z');
  expect(result.waiting).toMatchObject([
    { name, code: result.code, requestedAt: '2026-12-23T16:10:00.000Z' },
  ]);
  expect(JSON.stringify(result.waiting)).not.toContain(result.secret);
  expect(result.early).toEqual({ kind: 'waiting' });
  expect(result.collected).toMatchObject({ kind: 'paired', name });
  expect(result.key).toMatch(/^odin_[\w-]{43}$/);
  expect(result.again).toEqual({ kind: 'gone' });
  expect(result.left).toEqual([]);
  expect(result.caller).toMatchObject({ name, tools: ['search_history'] });
  // Neither the key, the secret nor the code is ever stored.
  for (const hidden of [result.key, result.secret, result.code]) {
    expect(result.log).not.toContain(hidden);
  }
});

test('the owner’s corrected name is the Caller’s name', async () => {
  const collected = await withPairing((pairing) =>
    Effect.gen(function* () {
      const { code, secret } = yield* started(pairing, 'Mimir');
      yield* approve(pairing, code, { name });
      return yield* pairing.collect(secret);
    }),
  );
  expect(collected).toMatchObject({ kind: 'paired', name });
});

test('a declined request pairs nobody and tells its session', async () => {
  const result = await withPairing((pairing, store) =>
    Effect.gen(function* () {
      const { code, secret } = yield* started(pairing);
      const [request] = yield* pairing.waiting;
      yield* pairing.decline(request?.id ?? '');
      return {
        answer: yield* pairing.collect(secret),
        waiting: yield* pairing.waiting,
        approved: yield* refusal(approve(pairing, code)),
        twice: yield* refusal(pairing.decline(request?.id ?? '')),
        callers: yield* store.callers,
      };
    }),
  );
  expect(result).toEqual({
    answer: { kind: 'declined' },
    waiting: [],
    approved: 'PairingGone',
    twice: 'PairingGone',
    callers: [],
  });
});

test('a request expires after 10 minutes, and an approved key 10 minutes after its approval', async () => {
  const result = await withPairing((pairing) =>
    Effect.gen(function* () {
      const late = yield* started(pairing);
      const kept = yield* started(pairing, 'loom');
      yield* TestClock.adjust('9 minutes');
      yield* approve(pairing, kept.code, { name: 'loom' });
      yield* TestClock.adjust('1 minute');
      const expired = yield* pairing.collect(late.secret);
      const listed = yield* pairing.waiting;
      const approved = yield* refusal(approve(pairing, late.code));
      yield* TestClock.adjust('8 minutes');
      const collected = yield* pairing.collect(kept.secret);
      const slow = yield* started(pairing, 'saga');
      yield* approve(pairing, slow.code, { name: 'saga' });
      yield* TestClock.adjust('10 minutes');
      return { expired, listed, approved, collected, slow: yield* pairing.collect(slow.secret) };
    }),
  );
  expect(result.expired).toEqual({ kind: 'gone' });
  expect(result.listed).toEqual([]);
  expect(result.approved).toBe('PairingGone');
  expect(result.collected).toMatchObject({ kind: 'paired', name: 'loom' });
  expect(result.slow).toEqual({ kind: 'gone' });
});

test('a refused approval leaves the request waiting, and a code approves once', async () => {
  const result = await withPairing((pairing) =>
    Effect.gen(function* () {
      const { code, secret } = yield* started(pairing);
      const id = (yield* pairing.waiting)[0]?.id ?? '';
      const noTool = yield* refusal(approve(pairing, code, { tools: [] }));
      const waiting = yield* pairing.collect(secret);
      const both = yield* Effect.all(
        [1, 2].map(() =>
          refusal(pairing.approve({ id, name, tools: ['list_threads'], replaces: null })),
        ),
        { concurrency: 2 },
      );
      return { noTool, waiting, both: both.toSorted() };
    }),
  );
  expect(result).toEqual({
    noTool: 'InvalidCallerTools',
    waiting: { kind: 'waiting' },
    both: ['PairingGone', 'accepted'],
  });
});

test('approving a second request under the same name replaces the first key', async () => {
  const result = await withPairing((pairing, store) =>
    Effect.gen(function* () {
      const first = yield* started(pairing);
      const second = yield* started(pairing);
      yield* approve(pairing, first.code);
      const old = keyHashOf(yield* pairing.collect(first.secret));
      const untold = yield* refusal(approve(pairing, second.code));
      yield* approve(pairing, second.code, { replaces: 1 });
      const now = keyHashOf(yield* pairing.collect(second.secret));
      return {
        untold,
        old: Option.isSome(yield* store.callerByKey(old)),
        now: Option.isSome(yield* store.callerByKey(now)),
      };
    }),
  );
  expect(result).toEqual({ untold: 'StaleCaller', old: false, now: true });
});

test('a name Odin cannot take is refused at once, and at most 10 requests wait', async () => {
  const result = await withPairing((pairing) =>
    Effect.gen(function* () {
      const invalid = yield* pairing.start(' mimir');
      const codes = yield* Effect.forEach(Array.from({ length: 10 }), () => started(pairing));
      const eleventh = yield* pairing.start(name);
      yield* TestClock.adjust('10 minutes');
      return {
        invalid,
        distinct: new Set(codes.map(({ code }) => code)).size,
        eleventh,
        later: (yield* pairing.start(name)).kind,
      };
    }),
  );
  expect(result.invalid).toEqual({
    kind: 'invalid',
    problem: 'Use one line with no invisible characters and no space at either end.',
  });
  expect(result.distinct).toBe(10);
  expect(result.eleventh).toEqual({ kind: 'full' });
  expect(result.later).toBe('started');
});
