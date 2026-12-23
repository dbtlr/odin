import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Clock, Effect } from 'effect';
import { CommandRejected } from '../thread-store/decider.ts';
import type { StoreError, ThreadStore } from '../thread-store/store.ts';
import { callerNameProblem } from './name.ts';

// Pairing (docs/thread-store.md, "Pairing requests"): a session asks under a
// proposed name and shows a code, the owner approves the request that shows
// the same code, and the session collects its key. Requests and uncollected
// keys live in memory alone, so a restart drops them.

/** How long the owner has to approve a request, and then the session to collect its key. */
const lifetimeMs = 10 * 60 * 1000;
/** The most requests that can wait for the owner at once. */
const maxWaiting = 10;
// No 0, 1, I or O, which read alike.
const codeAlphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** The form in which Odin keeps a key or a secret: its SHA-256, in lowercase hexadecimal. */
export const hashOf = (secret: string): string => createHash('sha256').update(secret).digest('hex');

const randomSecret = () => randomBytes(32).toString('base64url');
const codePart = () =>
  Array.from({ length: 4 }, () => codeAlphabet.charAt(randomInt(codeAlphabet.length))).join('');
const randomCode = () => `${codePart()}-${codePart()}`;
const isoTime = (ms: number) => new Date(ms).toISOString();

/** A request that waits for the owner, as the Callers page shows it. */
export interface WaitingPairing {
  readonly id: string;
  /** The name the session proposed. */
  readonly name: string;
  readonly code: string;
  readonly requestedAt: string;
  readonly expiresAt: string;
}

interface PairingRequest extends WaitingPairing {
  readonly secretHash: string;
  /**
   * Where the request stands. While `approving`, its key is being recorded,
   * so no second approval or decline can take it.
   */
  state:
    | { readonly kind: 'waiting' | 'approving' | 'declined' }
    | { readonly kind: 'paired'; readonly name: string; readonly key: string };
  /** When the request, or the key it holds, is dropped. */
  dropAt: number;
}

/** What starting a pairing answers the session. */
export type PairingStart =
  | {
      readonly kind: 'started';
      readonly code: string;
      readonly secret: string;
      readonly expiresAt: string;
    }
  | { readonly kind: 'invalid'; readonly problem: string }
  | { readonly kind: 'full' };

/** What asking for the key answers the session. `gone` covers a secret that never existed. */
export type PairingAnswer =
  | { readonly kind: 'waiting' | 'declined' | 'gone' }
  | { readonly kind: 'paired'; readonly name: string; readonly key: string };

export interface Pairing {
  readonly start: (name: string) => Effect.Effect<PairingStart>;
  readonly collect: (secret: string) => Effect.Effect<PairingAnswer>;
  /** The requests that wait for the owner, oldest first. */
  readonly waiting: Effect.Effect<ReadonlyArray<WaitingPairing>>;
  /** Pairs the Caller. A refused approval leaves the request waiting. */
  readonly approve: (approval: {
    readonly id: string;
    readonly name: string;
    readonly tools: ReadonlyArray<string>;
    readonly replaces: number | null;
  }) => Effect.Effect<void, CommandRejected | StoreError>;
  readonly decline: (id: string) => Effect.Effect<void, CommandRejected>;
}

const pairingGone = new CommandRejected({
  rule: 'PairingGone',
  message:
    'This request no longer waits: it expired or was already answered. Start pairing again from the session.',
});

/** Pairing over `store`, for the tools named in `served`. */
export function makePairing({
  store,
  served,
}: {
  readonly store: Pick<typeof ThreadStore.Service, 'execute'>;
  readonly served: ReadonlyArray<string>;
}): Pairing {
  const requests = new Map<string, PairingRequest>();

  /** The requests still held at `now`. A request whose key is being recorded is never dropped. */
  const held = (now: number) => {
    for (const { id, dropAt, state } of requests.values()) {
      if (dropAt <= now && state.kind !== 'approving') {
        requests.delete(id);
      }
    }
    return [...requests.values()];
  };
  const waitingAt = (now: number) => held(now).filter(({ state }) => state.kind === 'waiting');
  const waitingRequest = (id: string) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      const request = waitingAt(now).find((each) => each.id === id);
      return request === undefined ? Effect.fail(pairingGone) : Effect.succeed(request);
    });

  return {
    start: (name) =>
      Effect.map(Clock.currentTimeMillis, (now): PairingStart => {
        const problem = callerNameProblem(name);
        if (problem !== undefined) {
          return { kind: 'invalid', problem };
        }
        const waiting = waitingAt(now);
        if (waiting.length >= maxWaiting) {
          return { kind: 'full' };
        }
        let code = randomCode();
        while (waiting.some((request) => request.code === code)) {
          code = randomCode();
        }
        const secret = randomSecret();
        const id = randomUUID();
        const expiresAt = isoTime(now + lifetimeMs);
        requests.set(id, {
          id,
          name,
          code,
          requestedAt: isoTime(now),
          expiresAt,
          secretHash: hashOf(secret),
          state: { kind: 'waiting' },
          dropAt: now + lifetimeMs,
        });
        return { kind: 'started', code, secret, expiresAt };
      }),

    collect: (secret) =>
      Effect.map(Clock.currentTimeMillis, (now): PairingAnswer => {
        const secretHash = hashOf(secret);
        const request = held(now).find((each) => each.secretHash === secretHash);
        if (request === undefined) {
          return { kind: 'gone' };
        }
        const { state } = request;
        if (state.kind === 'paired') {
          requests.delete(request.id);
          return state;
        }
        return { kind: state.kind === 'declined' ? 'declined' : 'waiting' };
      }),

    waiting: Effect.map(Clock.currentTimeMillis, (now) =>
      waitingAt(now).map(({ id, name, code, requestedAt, expiresAt }) => ({
        id,
        name,
        code,
        requestedAt,
        expiresAt,
      })),
    ),

    approve: ({ id, name, tools, replaces }) =>
      Effect.gen(function* () {
        const request = yield* waitingRequest(id);
        request.state = { kind: 'approving' };
        const key = `odin_${randomSecret()}`;
        yield* store
          .execute({ _tag: 'PairCaller', name, keyHash: hashOf(key), tools, replaces, served })
          .pipe(
            Effect.onError(() =>
              Effect.sync(() => {
                request.state = { kind: 'waiting' };
              }),
            ),
          );
        request.state = { kind: 'paired', name, key };
        request.dropAt = (yield* Clock.currentTimeMillis) + lifetimeMs;
      }).pipe(Effect.uninterruptible),

    decline: (id) =>
      Effect.map(waitingRequest(id), (request) => {
        request.state = { kind: 'declined' };
      }),
  };
}
