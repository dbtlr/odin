import { randomUUID } from 'node:crypto';
import {
  StoreError,
  ThreadStore,
  configLoader,
  configPath,
  recordRun,
  startRun,
  storeFilePath,
  textAdapterFor,
  threadStoreLayer,
} from '@odin/core';
import type { RunMessages } from '@odin/core';
import {
  chatParamsFromRequestBody,
  memoryStream,
  resumeServerSentEventsResponse,
  toServerSentEventsResponse,
} from '@tanstack/ai';
import type { ModelMessage, UIMessage } from '@tanstack/ai';
import type { Context } from 'effect';
import { Data, Effect, Layer, Option, Scope, Stream } from 'effect';

// The configuration is read once, by the first request that needs it, and kept until restart.
const loadConfig = configLoader(configPath({ env: process.env, cwd: process.cwd() }));

// The Thread store stays open for the life of the server process.
const serverScope = Scope.makeUnsafe();
let openedStore: Promise<Context.Context<ThreadStore>> | undefined;

/**
 * Opens the Thread store at `file` once and keeps it open. A failed open is
 * tried again by the next request.
 */
function threadStoreAt(file: string): Effect.Effect<Context.Context<ThreadStore>, StoreError> {
  return Effect.tryPromise({
    try: () => {
      openedStore ??= Effect.runPromise(
        Layer.buildWithScope(threadStoreLayer({ file }), serverScope),
      ).catch((error: unknown) => {
        openedStore = undefined;
        throw error;
      });
      return openedStore;
    },
    catch: (cause) =>
      new StoreError({
        message: `Could not open the Thread store at ${file}. Check that its directory exists and is writable, or set store.file in the Odin config. ${String(cause)}`,
      }),
  });
}

/** A request body that is not JSON, not an AG-UI run input, or has no user message. */
class BadChatRequest extends Data.TaggedError('BadChatRequest')<{ readonly message: string }> {}

/**
 * Answers a chat request (docs/thread-store.md, "A chat message"). The newest
 * user message becomes an Input on the request's Thread and starts its Run;
 * the model receives the Thread's stored history, and the reply streams back
 * as Server-Sent Events while the store records it.
 */
export function respondToChat(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    if (request.headers.has('Last-Event-ID')) {
      // The chat client re-sends its POST with Last-Event-ID to reconnect.
      return followRun(request);
    }
    const params = yield* Effect.tryPromise({
      try: async () => chatParamsFromRequestBody(await request.json()),
      catch: (cause) => new BadChatRequest({ message: String(cause) }),
    });
    const text = newestUserText(params.messages);
    if (text === undefined) {
      return yield* new BadChatRequest({ message: 'The request has no user message.' });
    }
    const config = yield* loadConfig;
    const adapter = yield* textAdapterFor({ model: config.agent.model, env: process.env });
    const storeContext = yield* threadStoreAt(storeFilePath({ config, cwd: process.cwd() }));

    return yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { agent } = config;
      const { threadId, runId } = params;
      const inputId = randomUUID();
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll([
        { _tag: 'OpenThread', threadId, agentName: agent.name },
        {
          _tag: 'ReceiveInput',
          threadId,
          inputId,
          principal: { kind: 'owner' },
          input: { kind: 'chat', text },
        },
        { _tag: 'StartRun', threadId, runId, inputId },
      ]);
      const history = yield* store.threadMessages(threadId);
      const messages: RunMessages = history.map(({ role, text: content }) => ({ role, content }));
      const run = recordRun({
        runId,
        chunks: startRun({ agent, adapter, messages, threadId, runId }),
      }).pipe(Stream.provideContext(storeContext));
      // The Run's live output (ADR-0006): a client that disconnects detaches,
      // and the Run keeps going until the model finishes.
      return toServerSentEventsResponse(Stream.toAsyncIterable(run), {
        durability: { adapter: memoryStream({ runId }) },
      });
    }).pipe(Effect.provideContext(storeContext));
  }).pipe(
    Effect.catchTags({
      BadChatRequest: (error) =>
        Effect.succeed(Response.json({ error: error.message }, { status: 400 })),
      CommandRejected: (error) =>
        Effect.succeed(Response.json({ error: error.message }, { status: 409 })),
      ConfigError: (error) => serverError(error.message),
      StoreError: (error) => serverError(error.message),
    }),
  );
}

/**
 * Answers a chat GET (docs/thread-store.md). A request that names an offset or
 * a runId follows a Run ("Following a Run"). Otherwise it loads a Thread
 * ("Loading a Thread"): the Thread's stored messages and its Run in progress,
 * in the shape the chat client hydrates from.
 */
export function respondToChatQuery(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const query = new URL(request.url).searchParams;
    if (request.headers.has('Last-Event-ID') || query.has('offset') || query.has('runId')) {
      return followRun(request);
    }
    const threadId = query.get('threadId');
    if (threadId === null) {
      return Response.json({ error: 'Name a threadId to load a Thread.' }, { status: 400 });
    }
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreAt(storeFilePath({ config, cwd: process.cwd() }));
    return yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const messages = yield* store.threadMessages(threadId);
      const running = yield* store.runningRun(threadId);
      return Response.json({
        messages: messages.map(({ sequence, role, text }) => ({
          id: String(sequence),
          role,
          parts: [{ type: 'text', content: text }],
        })),
        activeRun: Option.match(running, {
          onNone: () => null,
          onSome: (run) => ({ runId: run.id }),
        }),
        interrupts: null,
      });
    }).pipe(Effect.provideContext(storeContext));
  }).pipe(
    Effect.catchTags({
      ConfigError: (error) => serverError(error.message),
      StoreError: (error) => serverError(error.message),
    }),
  );
}

/**
 * Serves a Run's live output (docs/thread-store.md, "Following a Run"): from
 * the offset in Last-Event-ID, or else in `?offset`, to the Run's last chunk.
 * It records nothing and never starts the model.
 */
function followRun(request: Request): Response {
  return resumeServerSentEventsResponse({ adapter: memoryStream(request) });
}

function serverError(message: string): Effect.Effect<Response> {
  return Effect.sync(() => {
    console.error(message);
    return Response.json({ error: message }, { status: 500 });
  });
}

/** The text of the newest user message, or undefined when there is none with text. */
function newestUserText(messages: ReadonlyArray<UIMessage | ModelMessage>): string | undefined {
  const newest = messages.findLast((message) => message.role === 'user');
  if (newest === undefined) {
    return undefined;
  }
  const parts: ReadonlyArray<unknown> =
    'parts' in newest
      ? newest.parts
      : typeof newest.content === 'string'
        ? [{ type: 'text', content: newest.content }]
        : (newest.content ?? []);
  const text = parts.flatMap((part) => textOfPart(part) ?? []).join('');
  return text === '' ? undefined : text;
}

/**
 * The text of one message part. TanStack AI's parts carry it in `content`;
 * AG-UI text parts that pass through unconverted carry it in `text`.
 */
function textOfPart(part: unknown): string | undefined {
  if (typeof part !== 'object' || part === null || !('type' in part) || part.type !== 'text') {
    return undefined;
  }
  if ('content' in part && typeof part.content === 'string') {
    return part.content;
  }
  if ('text' in part && typeof part.text === 'string') {
    return part.text;
  }
  return undefined;
}
