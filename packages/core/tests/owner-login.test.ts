import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { TestClock } from 'effect/testing';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { ownerLogin } from '../src/owner-login.ts';
import { ThreadStore, threadStoreLayer } from '../src/thread-store/store.ts';

// The owner's login (docs/configuration.md, "The owner's login").

const password = 'correct horse battery';
let directory = '';
let file = '';
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'odin-login-'));
  file = join(directory, 'odin.db');
});
afterEach(() => {
  rmSync(directory, { recursive: true });
});

/** Runs `program` with a store of its own and a clock the test moves. */
const run = <A, E>(program: Effect.Effect<A, E, ThreadStore>) =>
  Effect.runPromise(
    program.pipe(Effect.provide(threadStoreLayer({ file })), Effect.provide(TestClock.layer())),
  );

const logIn = (login: ReturnType<typeof ownerLogin>, candidate = password) =>
  Effect.gen(function* () {
    const result = yield* login.logIn(candidate, yield* ThreadStore);
    if (result.kind !== 'logged-in') {
      return yield* Effect.die(`Not logged in: ${result.kind}`);
    }
    return result.token;
  });
const check = (login: ReturnType<typeof ownerLogin>, token: string) =>
  Effect.flatMap(ThreadStore, (store) => login.check(token, store));
const attempt = (login: ReturnType<typeof ownerLogin>, candidate: string) =>
  Effect.flatMap(ThreadStore, (store) => login.logIn(candidate, store));

test('the right password gives a token that counts, and nothing else does', async () => {
  await run(
    Effect.gen(function* () {
      const login = ownerLogin(password);
      expect(yield* attempt(login, 'correct horse batterz')).toEqual({ kind: 'wrong' });
      const token = yield* logIn(login);

      expect(yield* check(login, token)).toBe('current');
      expect(yield* check(login, `${token}x`)).toBe('none');
      expect(yield* check(login, '')).toBe('none');
      expect(yield* logIn(login)).not.toBe(token);
    }),
  );
});

test('a login lasts 30 days from its last use', async () => {
  await run(
    Effect.gen(function* () {
      const login = ownerLogin(password);
      const [used, unused] = [yield* logIn(login), yield* logIn(login)];

      yield* TestClock.adjust('29 days');
      expect(yield* check(login, used)).toBe('renewed');
      expect(yield* check(login, used)).toBe('current');
      yield* TestClock.adjust('2 days');
      expect(yield* check(login, unused)).toBe('none');
      expect(yield* check(login, used)).toBe('renewed');
      yield* TestClock.adjust('30 days');
      expect(yield* check(login, used)).toBe('none');
    }),
  );
});

test('logging out ends that login alone', async () => {
  await run(
    Effect.gen(function* () {
      const login = ownerLogin(password);
      const [one, other] = [yield* logIn(login), yield* logIn(login)];

      yield* login.logOut(one, yield* ThreadStore);

      expect(yield* check(login, one)).toBe('none');
      expect(yield* check(login, other)).toBe('current');
    }),
  );
});

test('a login outlasts a restart, and not a changed password', async () => {
  const token = await run(logIn(ownerLogin(password)));

  expect(await run(check(ownerLogin(password), token))).toBe('current');
  expect(await run(check(ownerLogin('another long password'), token))).toBe('none');
});

test('the store holds neither the token nor the password', async () => {
  const token = await run(logIn(ownerLogin(password)));

  const bytes = readFileSync(file).toString('latin1');
  expect(bytes).toContain('owner_logins');
  expect(bytes).not.toContain(token);
  expect(bytes).not.toContain(password);
});

test('logging in drops the logins that have expired', async () => {
  await run(
    Effect.gen(function* () {
      const login = ownerLogin(password);
      const store = yield* ThreadStore;
      yield* logIn(login);
      yield* TestClock.adjust('31 days');
      yield* logIn(login);

      expect(yield* store.logins.count).toBe(1);
    }),
  );
});

test('ten wrong passwords refuse every try until the oldest is 15 minutes old', async () => {
  await run(
    Effect.gen(function* () {
      const login = ownerLogin(password);
      const token = yield* logIn(login);
      expect(yield* attempt(login, 'wrong')).toEqual({ kind: 'wrong' });
      yield* TestClock.adjust('5 minutes');
      for (let tries = 0; tries < 9; tries += 1) {
        expect(yield* attempt(login, 'wrong')).toEqual({ kind: 'wrong' });
      }

      // Neither a right nor a wrong try is checked or counted while it refuses.
      const refused = { kind: 'refused', retryAfterSeconds: 600 };
      expect(yield* attempt(login, password)).toEqual(refused);
      expect(yield* attempt(login, 'wrong')).toEqual(refused);
      expect(yield* check(login, token)).toBe('current');

      yield* TestClock.adjust('10 minutes');
      expect(yield* attempt(login, 'wrong')).toEqual({ kind: 'wrong' });
      expect(yield* attempt(login, password)).toEqual({ kind: 'refused', retryAfterSeconds: 300 });
    }),
  );
});

test('a password that is accepted clears the count', async () => {
  await run(
    Effect.gen(function* () {
      const login = ownerLogin(password);
      for (let round = 0; round < 3; round += 1) {
        for (let tries = 0; tries < 9; tries += 1) {
          expect(yield* attempt(login, 'wrong')).toEqual({ kind: 'wrong' });
        }
        yield* logIn(login);
      }
    }),
  );
});
