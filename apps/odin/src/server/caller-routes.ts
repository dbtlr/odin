import { CommandRejected, ThreadStore } from '@odin/core';
import type { Pairing, StoreError } from '@odin/core';
import { Context, Effect, Option, Schema } from 'effect';
import { CallerChange } from '../callers-api.ts';
import type { CallersView } from '../callers-api.ts';
import { mcpServerFor, threadStoreFor } from './chat.ts';
import { loadConfig } from './config.ts';

// Pairing for a session (docs/configuration.md, "Pair a Caller") and the
// owner's Callers (docs/thread-store.md, "Managing Callers"). The owner's
// routes are the owner's own hand: Odin has no sign-in, so only the proxy
// keeps a Caller's machine away from them.

const noStore = { 'Cache-Control': 'no-store' };
const answer = (body: Schema.JsonObject, status: number) =>
  Response.json(body, { status, headers: noStore });

const decodeStart = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }));
const decodeCollect = Schema.decodeUnknownOption(Schema.Struct({ secret: Schema.String }));
const decodeChange = Schema.decodeUnknownOption(CallerChange);

const bodyOf = (request: Request) => Effect.promise(() => request.json().catch(() => null));

/** Answers a session's request with `respond`, or 404 when Odin serves no tool to pair for. */
function withPairing(respond: (pairing: Pairing) => Effect.Effect<Response>) {
  return Effect.gen(function* () {
    const server = yield* mcpServerFor(yield* loadConfig);
    return server === undefined
      ? answer({ error: 'Odin serves no tools to Callers, so there is nothing to pair for.' }, 404)
      : yield* respond(server.pairing);
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(error.message);
        return answer({ error: 'Odin could not answer. Its log says what went wrong.' }, 500);
      }),
    ),
  );
}

/** `POST /mcp/pair`: a session asks to pair under a name, and gets a code to show and its secret. */
export function respondToPair(request: Request): Effect.Effect<Response> {
  return withPairing((pairing) =>
    Effect.gen(function* () {
      const body = decodeStart(yield* bodyOf(request));
      if (Option.isNone(body)) {
        return answer({ error: 'Send the name you want the Caller to have, as “name”.' }, 400);
      }
      const started = yield* pairing.start(body.value.name);
      switch (started.kind) {
        case 'started': {
          const { code, secret, expiresAt } = started;
          return answer({ code, secret, expiresAt }, 201);
        }
        case 'invalid':
          return answer({ error: started.problem }, 400);
        case 'full':
          return answer(
            {
              error:
                'Too many pairing requests are waiting. Approve or decline them in Odin, or try again in 10 minutes.',
            },
            429,
          );
      }
    }),
  );
}

/** `POST /mcp/pair/key`: a session collects its key, once, after the owner approved its code. */
export function respondToPairKey(request: Request): Effect.Effect<Response> {
  return withPairing((pairing) =>
    Effect.gen(function* () {
      const body = decodeCollect(yield* bodyOf(request));
      if (Option.isNone(body)) {
        return answer({ error: 'Send the secret that starting the pairing gave you.' }, 400);
      }
      const collected = yield* pairing.collect(body.value.secret);
      switch (collected.kind) {
        case 'paired':
          return answer({ name: collected.name, key: collected.key }, 200);
        case 'waiting':
          return answer(
            { status: 'Waiting for the owner to approve the code. Ask again in a few seconds.' },
            202,
          );
        case 'declined':
          return answer({ error: 'The owner declined this pairing.' }, 403);
        case 'gone':
          return answer(
            {
              error:
                'This secret collects no key: it expired, its key was already collected, or Odin restarted. Start pairing again.',
            },
            410,
          );
      }
    }),
  );
}

function callersView(store: typeof ThreadStore.Service, server: McpServer | undefined) {
  return Effect.map(
    Effect.all([store.callers, server?.pairing.waiting ?? Effect.succeed([])]),
    ([callers, waiting]): CallersView => ({ callers, waiting, tools: server?.served ?? [] }),
  );
}
type McpServer = NonNullable<Effect.Success<ReturnType<typeof mcpServerFor>>>;

const notServing = new CommandRejected({
  rule: 'PairingGone',
  message:
    'Odin serves no tools to Callers now. List a tool in the mcp section of its configuration and restart it.',
});

function make(
  change: CallerChange,
  store: typeof ThreadStore.Service,
  server: McpServer | undefined,
): Effect.Effect<void, CommandRejected | StoreError> {
  switch (change.action) {
    case 'approve':
      return server === undefined ? Effect.fail(notServing) : server.pairing.approve(change);
    case 'decline':
      return server === undefined ? Effect.fail(notServing) : server.pairing.decline(change.id);
    case 'tools': {
      const { name, revision, tools } = change;
      const served = server?.served ?? [];
      return Effect.asVoid(
        store.execute({ _tag: 'SetCallerTools', name, revision, tools, served }),
      );
    }
    case 'revoke':
      return Effect.asVoid(store.execute({ _tag: 'RevokeCallerKey', name: change.name }));
  }
}

/**
 * `GET /api/callers` answers the owner's Callers, the pairing requests that
 * wait and the tools Odin serves. With `request`, `POST /api/callers` makes
 * one change first: 409 with the sentence that refuses it, 400 for a request
 * that is no change.
 */
export function respondToCallers(request?: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const config = yield* loadConfig;
    const store = Context.get(yield* threadStoreFor(config), ThreadStore);
    const server = yield* mcpServerFor(config);
    if (request !== undefined) {
      const change = decodeChange(yield* bodyOf(request));
      if (Option.isNone(change)) {
        return answer({ error: 'Choose a valid change to a Caller.' }, 400);
      }
      yield* make(change.value, store, server);
    }
    return Response.json(yield* callersView(store, server), { headers: noStore });
  }).pipe(
    Effect.catchTag('CommandRejected', ({ message }) =>
      Effect.succeed(answer({ error: message }, 409)),
    ),
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(error.message);
        return answer({ error: error.message }, 500);
      }),
    ),
  );
}
