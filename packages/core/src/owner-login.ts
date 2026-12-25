import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Clock, Effect } from 'effect';
import type { SqlError } from 'effect/sql/SqlError';
import type { ThreadStore } from './thread-store/store.ts';

// The owner's login (docs/configuration.md, "The owner's login"). It knows
// nothing of HTTP: the Odin server maps it onto cookies and routes.

/** How long a login lasts from its last use, in seconds. */
export const loginSeconds = 30 * 24 * 60 * 60;
// A use is recorded at most once in this time, so a page that polls does not
// write to the store each time.
const useEveryMs = 60 * 60 * 1000;
const maxWrong = 10;
const windowMs = 15 * 60 * 1000;

type Store = Pick<typeof ThreadStore.Service, 'logins'>;

export type LoginAttempt =
  | { readonly kind: 'logged-in'; readonly token: string }
  | { readonly kind: 'wrong' }
  | { readonly kind: 'refused'; readonly retryAfterSeconds: number };

/** `renewed` is a use that was recorded, so the browser's cookie is due a new end as well. */
export type LoginCheck = 'current' | 'renewed' | 'none';

const sha256 = (text: string) => createHash('sha256').update(text).digest();
const isoTime = (ms: number) => new Date(ms).toISOString();

/** The logins of an owner with this password. Wrong passwords are counted here, in memory. */
export function ownerLogin(password: string) {
  const passwordHash = sha256(password);
  // Keyed by the password, so a changed one matches no login that it did not make.
  const hashOf = (token: string) => createHmac('sha256', passwordHash).update(token).digest('hex');
  let wrongAt: ReadonlyArray<number> = [];

  function logIn(candidate: string, store: Store): Effect.Effect<LoginAttempt, SqlError> {
    return Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      wrongAt = wrongAt.filter((at) => at > now - windowMs);
      const [oldest] = wrongAt;
      if (oldest !== undefined && wrongAt.length >= maxWrong) {
        return {
          kind: 'refused',
          retryAfterSeconds: Math.ceil((oldest + windowMs - now) / 1000),
        } as const;
      }
      // Digests have one length, so the comparison takes one time.
      if (!timingSafeEqual(sha256(candidate), passwordHash)) {
        wrongAt = [...wrongAt, now];
        return { kind: 'wrong' } as const;
      }
      const token = randomBytes(32).toString('base64url');
      yield* store.logins.add(hashOf(token), isoTime(now), isoTime(now - loginSeconds * 1000));
      wrongAt = [];
      return { kind: 'logged-in', token } as const;
    });
  }

  function check(token: string, store: Store): Effect.Effect<LoginCheck, SqlError> {
    return Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const lastUsed = Date.parse((yield* store.logins.lastUsed(hashOf(token))) ?? '');
      if (!(lastUsed > now - loginSeconds * 1000)) {
        return 'none';
      }
      if (lastUsed > now - useEveryMs) {
        return 'current';
      }
      yield* store.logins.use(hashOf(token), isoTime(now));
      return 'renewed';
    });
  }

  const logOut = (token: string, store: Store) => store.logins.remove(hashOf(token));

  return { logIn, check, logOut };
}
export type OwnerLogin = ReturnType<typeof ownerLogin>;
