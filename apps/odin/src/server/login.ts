import { loginSeconds, ownerLogin } from '@odin/core';
import type { LoginCheck, ThreadStore } from '@odin/core';
import { Effect, Option, Schema } from 'effect';
import { nextPath } from '../next-path.ts';
import { ownerPassword } from '../owner-password.ts';
import { openedThreadStore } from './chat.ts';

// The owner's login over HTTP (docs/configuration.md, "The owner's login").
// `guard` stands in front of every route, so a route that is not named here
// needs the login.

type Store = typeof ThreadStore.Service;

// The built server has checked the password by now. The development and
// preview servers have not, so there a bad one closes everything it protects.
function configuredLogin() {
  try {
    const password = ownerPassword(process.env);
    return password === undefined ? 'none' : ownerLogin(password);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 'unusable';
  }
}
const login = configuredLogin();
/** Whether this server has a login, so that the owner can log out. */
export const hasLogin = login !== 'none';

const secure = process.env['ODIN_ORIGIN'] !== undefined;
// The prefix makes the browser refuse a cookie of this name that a sibling
// host set. It needs HTTPS.
const cookieName = secure ? '__Host-odin_login' : 'odin_login';

const cookie = (token: string, maxAge: number) =>
  `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

function tokenOf(request: Request): string {
  const pairs = (request.headers.get('cookie') ?? '').split(';').map((pair) => pair.trim());
  return (
    pairs.find((pair) => pair.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? ''
  );
}

const answer = (body: Schema.JsonObject, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
const done = (setCookie: string, headers: Record<string, string> = {}) =>
  new Response(null, {
    status: 204,
    headers: { 'cache-control': 'no-store', 'set-cookie': setCookie, ...headers },
  });
const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { 'cache-control': 'no-store', location } });
const unavailable = () =>
  answer({ error: 'Odin can’t check who you are now. The server’s log says why.' }, 503);

/** What `use` answers with the open store, or `otherwise` when the store is not usable. */
function withStore<A>(
  use: (store: Store) => Effect.Effect<A, { readonly message: string }>,
  otherwise: () => A,
): Effect.Effect<A> {
  return Effect.gen(function* () {
    const store = yield* openedThreadStore();
    return Option.isNone(store) ? otherwise() : yield* use(store.value);
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(`Odin could not check a login: ${error.message}`);
        return otherwise();
      }),
    ),
  );
}

const maxBody = 4096;
const decodeLogin = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ password: Schema.String })),
);

/** The request's text, or an empty one when it is longer than a login can be. Anyone can send it. */
async function shortBody(request: Request): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBody) {
      return '';
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return text;
}

/** `POST /api/login` */
export function respondToLogin(request: Request): Effect.Effect<Response> {
  if (login === 'none') {
    return Effect.succeed(answer({ error: 'This Odin has no password.' }, 404));
  }
  if (login === 'unusable') {
    return Effect.succeed(unavailable());
  }
  return Effect.gen(function* () {
    const body = decodeLogin(yield* Effect.promise(() => shortBody(request).catch(() => '')));
    if (Option.isNone(body)) {
      return answer({ error: 'Send the password, as “password”.' }, 400);
    }
    return yield* withStore(
      (store) =>
        Effect.map(login.logIn(body.value.password, store), (attempt) => {
          switch (attempt.kind) {
            case 'logged-in':
              return done(cookie(attempt.token, loginSeconds));
            case 'wrong':
              return answer({ error: 'Wrong password.' }, 401);
            case 'refused': {
              const { retryAfterSeconds } = attempt;
              return answer({ error: 'Too many tries.', retryAfterSeconds }, 429, {
                'retry-after': String(retryAfterSeconds),
              });
            }
          }
        }),
      unavailable,
    );
  });
}

/** `POST /api/logout`. The browser drops the attachments it cached as well. */
export function respondToLogout(request: Request): Effect.Effect<Response> {
  return withStore(
    (store) =>
      (typeof login === 'string' ? Effect.void : login.logOut(tokenOf(request), store)).pipe(
        Effect.as(done(cookie('', 0), { 'clear-site-data': '"cache"' })),
      ),
    unavailable,
  );
}

/** Whether a page of another host sent the request. A proxy may change the scheme, never the host. */
function fromElsewhere(request: Request): boolean {
  const origin = request.headers.get('origin');
  return origin !== null && URL.parse(origin)?.host !== new URL(request.url).host;
}

type Need = 'nothing' | 'key' | 'login';

/** What a request needs. It goes by the exact address: any other spelling needs the login. */
function needOf(method: string, path: string): Need {
  const reads = method === 'GET' || method === 'HEAD';
  switch (path) {
    case '/health':
    case '/sw.js':
      return reads ? 'nothing' : 'login';
    case '/api/login':
      return method === 'POST' ? 'nothing' : 'login';
    case '/mcp':
      return 'key';
    case '/mcp/pair':
    case '/mcp/pair/key':
      return method === 'POST' ? 'key' : 'login';
    default:
      return 'login';
  }
}

type Handle = () => Response | Promise<Response>;

const handled = (handle: Handle) => Effect.promise(async () => handle());

/** The request's login, or 'unknown' while nothing can tell. */
function loginOf(token: string): Effect.Effect<LoginCheck | 'unknown'> {
  if (typeof login === 'string') {
    return Effect.succeed('unknown');
  }
  return token === ''
    ? Effect.succeed('none')
    : withStore<LoginCheck | 'unknown'>(
        (store) => login.check(token, store),
        () => 'unknown',
      );
}

/** Answers a request that has its login with `handle`, or says to log in. */
function withLogin(request: Request, handle: Handle): Effect.Effect<Response> {
  const { pathname, search, searchParams } = new URL(request.url);
  const reads = request.method === 'GET' || request.method === 'HEAD';
  const page = reads && !/^\/(?:api|_serverFn)(?:\/|$)/.test(pathname);
  const onLoginPage = reads && pathname === '/login';
  const token = tokenOf(request);
  return Effect.gen(function* () {
    const found = yield* loginOf(token);
    if (found === 'none' || found === 'unknown') {
      if (onLoginPage) {
        return yield* handled(handle);
      }
      if (page) {
        return redirect(`/login?next=${encodeURIComponent(pathname + search)}`);
      }
      return found === 'none' ? answer({ error: 'Log in to Odin first.' }, 401) : unavailable();
    }
    const response = onLoginPage
      ? redirect(nextPath(searchParams.get('next')))
      : yield* handled(handle);
    // Logging out sets the cookie itself, and has the last word.
    if (found === 'current' || response.headers.has('set-cookie')) {
      return response;
    }
    const renewed = new Response(response.body, response);
    renewed.headers.set('set-cookie', cookie(token, loginSeconds));
    return renewed;
  });
}

function guarded(request: Request, handle: Handle): Effect.Effect<Response> {
  if (fromElsewhere(request)) {
    return Effect.succeed(new Response('Unexpected origin.', { status: 403 }));
  }
  const { pathname } = new URL(request.url);
  if (login === 'none') {
    return pathname === '/login' ? Effect.succeed(redirect('/chat')) : handled(handle);
  }
  switch (needOf(request.method, pathname)) {
    case 'nothing':
      return handled(handle);
    // The route checks the key itself, once there is a store to check it in.
    case 'key':
      return withStore(() => handled(handle), unavailable);
    case 'login':
      return withLogin(request, handle);
  }
}

/**
 * Answers `request` with `handle` when it carries what its address needs. No
 * answer can be framed or embedded by another site, a sibling host included,
 * whose page would send the owner's cookie along.
 */
export async function guard(request: Request, handle: Handle): Promise<Response> {
  const answered = await Effect.runPromise(guarded(request, handle));
  const response = new Response(answered.body, answered);
  response.headers.set('x-frame-options', 'DENY');
  response.headers.set('cross-origin-resource-policy', 'same-origin');
  return response;
}
