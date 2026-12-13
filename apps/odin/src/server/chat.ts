import { createHash, randomUUID } from 'node:crypto';
import {
  ConfigError,
  StoreError,
  ThreadStore,
  makeRunStop,
  recordRun,
  recoverRuns,
  startRun,
  storeFilePath,
  textAdapterFor,
  threadStoreLayer,
} from '@odin/core';
import type {
  AgentConfig,
  Exchange,
  OdinConfig,
  RunMessages,
  RunRecord,
  RunStop,
} from '@odin/core';
import type { AnyTextAdapter } from '@tanstack/ai';
import {
  chatParamsFromRequestBody,
  memoryStream,
  resumeServerSentEventsResponse,
  toServerSentEventsResponse,
} from '@tanstack/ai';
import type { ModelMessage, UIMessage } from '@tanstack/ai';
import { Context, Data, Effect, Exit, Layer, Option, Schema, Scope, Stream } from 'effect';
import { initializeSettings, readSettings, runtimeAgent } from './settings-store.ts';
import { loadConfig } from './config.ts';

// The Thread store stays open for the life of the server process.
const serverScope = Scope.makeUnsafe();
let openedStore: Promise<Context.Context<ThreadStore>> | undefined;

// The Runs this server process started. Recovery at boot never settles them,
// even when a module reload under the development server opens the store a
// second time in the same process, so the set lives on globalThis.
const ownRunsKey = Symbol.for('@odin/odin/own-runs');
// The stop handle of each Run this server process is running, by Run id
// (docs/thread-store.md, "Stopping a Run"). It survives a module reload for
// the same reason.
const liveRunsKey = Symbol.for('@odin/odin/live-runs');
const replyingKey = Symbol.for('@odin/odin/replying');
const processGlobal: typeof globalThis & {
  [replyingKey]?: Set<string>;
  [ownRunsKey]?: Set<string>;
  [liveRunsKey]?: Map<string, RunStop>;
} = globalThis;
const replying = (processGlobal[replyingKey] ??= new Set<string>());
const ownRuns = (processGlobal[ownRunsKey] ??= new Set<string>());
const liveRuns = (processGlobal[liveRunsKey] ??= new Map<string, RunStop>());

/** Drops a Run's stop handle, unless another Run with the same id has replaced it. */
function forgetLiveRun(runId: string, stop: RunStop): Effect.Effect<void> {
  return Effect.sync(() => {
    if (liveRuns.get(runId) === stop) {
      liveRuns.delete(runId);
      replying.delete(runId);
    }
  });
}

/** The owner, who is behind every chat Input and every stop so far. */
const owner = { kind: 'owner' } as const;

/**
 * Opens the Thread store named by the configuration once, recovers the Runs a
 * stopped server process left `running`, and keeps the store open
 * (docs/thread-store.md, "Recovery at boot"). Requests wait for the recovery.
 * A failed open is tried again by the next request.
 */
export function threadStoreFor(
  config: OdinConfig,
): Effect.Effect<Context.Context<ThreadStore>, StoreError> {
  const file = storeFilePath({ config, cwd: process.cwd() });
  return Effect.tryPromise({
    try: () => {
      openedStore ??= Effect.runPromise(openAndRecover(config, file)).catch((error: unknown) => {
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

function openAndRecover(config: OdinConfig, file: string) {
  return Effect.gen(function* () {
    const scope = yield* Scope.fork(serverScope);
    return yield* Effect.gen(function* () {
      const storeContext = yield* Layer.buildWithScope(threadStoreLayer({ file }), scope);
      const store = Context.get(storeContext, ThreadStore);
      yield* initializeSettings(store, config);
      const saved = yield* readSettings(store);
      const agent = runtimeAgent(config, saved);
      const retries = yield* recoverRuns({
        agent,
        newRunId: () => {
          const runId = randomUUID();
          ownRuns.add(runId);
          return runId;
        },
        ownRuns,
      }).pipe(Effect.provideContext(storeContext));
      yield* Effect.forEach(
        retries,
        (retry) => startRetry({ agent, provider: saved.model.provider, retry, storeContext }),
        {
          concurrency: 'unbounded',
          discard: true,
        },
      );
      return storeContext;
    }).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
  });
}

function missingProvider(name: string) {
  return (
    'The saved provider ' +
    name +
    ' is unavailable. Restore it on the server or choose another provider in Settings.'
  );
}

/**
 * Starts a retry that recovery recorded, with no client attached, and waits
 * until its first chunk is in its live output. A retry that cannot start is
 * recorded as failed with what to fix.
 */
function startRetry({
  agent,
  provider,
  retry,
  storeContext,
}: {
  readonly agent: AgentConfig | undefined;
  readonly provider: string;
  readonly retry: RunRecord;
  readonly storeContext: Context.Context<ThreadStore>;
}): Effect.Effect<void> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    if (!agent) {
      yield* store.execute({ _tag: 'FailRun', runId: retry.id, reason: missingProvider(provider) });
      return;
    }
    const thread = yield* store.thread(retry.threadId);
    const owner = Option.getOrUndefined(thread)?.agentName;
    if (owner !== agent.name) {
      yield* store.execute({
        _tag: 'FailRun',
        runId: retry.id,
        reason: `Thread ${retry.threadId} belongs to the Agent ${String(owner)}, but the hosted Agent has id ${agent.name}.`,
      });
      return;
    }
    const adapter = yield* textAdapterFor({ model: agent.model, env: process.env }).pipe(
      Effect.catchTag('ConfigError', (error) =>
        store
          .execute({ _tag: 'FailRun', runId: retry.id, reason: error.message })
          .pipe(Effect.as(undefined)),
      ),
    );
    if (adapter === undefined) {
      return;
    }
    const stop = yield* makeRunStop;
    liveRuns.set(retry.id, stop);
    const response = yield* streamRun({
      agent,
      adapter,
      threadId: retry.threadId,
      runId: retry.id,
      stop,
      storeContext,
    }).pipe(Effect.onError(() => forgetLiveRun(retry.id, stop)));
    // Reading the response is what pulls the Run, as a client would. Its first
    // chunk is in the live output once the first read returns.
    const reader = response.body?.getReader();
    if (reader !== undefined) {
      yield* Effect.promise(() => reader.read());
      void drain(reader);
    }
  }).pipe(
    Effect.provideContext(storeContext),
    Effect.catch((error) =>
      Effect.sync(() => console.error(`Could not start the retry ${retry.id}:`, error)),
    ),
  );
}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    while (!(await reader.read()).done) {
      // The chunks go to the Run's live output; nobody reads them here.
    }
  } catch (error) {
    console.error('A retry stopped streaming:', error);
  }
}

/**
 * Opens the Thread store as the server entry loads, which recovers the Runs a
 * stopped process left `running`. A failure is logged and the server keeps
 * running; the next request that needs the store tries again.
 */
export function openThreadStoreAtBoot(): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const config = yield* loadConfig;
      yield* threadStoreFor(config);
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => console.error(`Odin could not open its Thread store: ${error.message}`)),
      ),
    ),
  );
}

/**
 * Starts the model on a Thread's stored messages for a recorded Run, records
 * the Run as it streams, and answers with its live output (ADR-0006): a client
 * that disconnects detaches, and the Run keeps going until the model finishes
 * or `stop` stops it. The Run's stop handle is dropped when its stream ends.
 */
function streamRun({
  agent,
  adapter,
  threadId,
  runId,
  stop,
  storeContext,
}: {
  readonly agent: AgentConfig;
  readonly adapter: AnyTextAdapter;
  readonly threadId: string;
  readonly runId: string;
  readonly stop: RunStop;
  readonly storeContext: Context.Context<ThreadStore>;
}): Effect.Effect<Response, StoreError> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const history = yield* store.threadMessages(threadId);
    const messages: RunMessages = history.map(({ role, text: content }) => ({ role, content }));
    const run = recordRun({
      runId,
      chunks: startRun({ agent, adapter, messages, threadId, runId }),
      stop,
    }).pipe(
      Stream.map((chunk) => {
        if (chunk.type === 'TEXT_MESSAGE_CONTENT' && chunk.delta) {
          replying.add(runId);
        }
        return chunk;
      }),
      Stream.provideContext(storeContext),
      Stream.ensuring(forgetLiveRun(runId, stop)),
    );
    return toServerSentEventsResponse(Stream.toAsyncIterable(run), {
      durability: { adapter: memoryStream({ runId }) },
    });
  }).pipe(Effect.provideContext(storeContext));
}

/**
 * A chat or stop request that cannot be answered: a body that is not JSON or
 * not the expected shape, a chat request with no user message, or a runId
 * that is empty or contains a carriage return or a line feed.
 */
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
    const topicId = params.forwardedProps['topicId'];
    if (topicId !== undefined && (typeof topicId !== 'string' || !topicId)) {
      return yield* new BadChatRequest({ message: 'Choose a valid Topic.' });
    }
    const text = newestUserText(params.messages);
    if (text === undefined) {
      return yield* new BadChatRequest({ message: 'The request has no user message.' });
    }
    yield* checkRunId(params.runId);
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreFor(config);
    const saved = yield* readSettings(Context.get(storeContext, ThreadStore));
    const agent = runtimeAgent(config, saved);
    if (!agent) {
      return yield* new ConfigError({ message: missingProvider(saved.model.provider) });
    }
    const adapter = yield* textAdapterFor({ model: agent.model, env: process.env });

    return yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { threadId, runId } = params;
      const inputId = randomUUID();
      // Recorded before Start Run, so that recovery never takes this live Run
      // for one that a stopped process left behind.
      ownRuns.add(runId);
      // Registered before Start Run, so that a stop that arrives as soon as
      // the Run is `running` finds the Run's handle. A repeated Run id keeps
      // the handle of the Run that already has it, and Start Run rejects it.
      const stop = yield* makeRunStop;
      if (!liveRuns.has(runId)) {
        liveRuns.set(runId, stop);
      }
      return yield* Effect.gen(function* () {
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* store.executeAll([
          { _tag: 'OpenThread', threadId, agentName: agent.name, topicId },
          {
            _tag: 'ReceiveInput',
            threadId,
            inputId,
            principal: owner,
            input: { kind: 'chat', text },
          },
          { _tag: 'StartRun', threadId, runId, inputId },
        ]);
        return yield* streamRun({ agent, adapter, threadId, runId, stop, storeContext });
      }).pipe(Effect.onError(() => forgetLiveRun(runId, stop)));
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

const StopRequest = Schema.Struct({ runId: Schema.String, threadId: Schema.String });
const decodeStopRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(StopRequest));

/**
 * Answers a stop request (docs/thread-store.md, "Stopping a Run"): stops the
 * named Run of the named Thread on the owner's behalf and answers 204 once Run
 * stopped is recorded, or says why the Run was not stopped.
 */
export function respondToStop(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const notAStopRequest = new BadChatRequest({
      message: 'A stop request is JSON that names the runId and the threadId of the Run, as text.',
    });
    const body = yield* Effect.tryPromise({
      try: () => request.text(),
      catch: () => notAStopRequest,
    });
    const { runId, threadId } = yield* decodeStopRequest(body).pipe(
      Effect.mapError(() => notAStopRequest),
    );
    yield* checkRunId(runId);
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreFor(config);
    return yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const run = Option.getOrUndefined(yield* store.run(runId));
      if (run?.threadId !== threadId) {
        return Response.json({ error: `Thread ${threadId} has no Run ${runId}.` }, { status: 404 });
      }
      if (run.status !== 'running') {
        return runEnded(runId, run.status);
      }
      const live = liveRuns.get(runId);
      // A Run that no server process is running has nothing to abort.
      const { tookHold, status } =
        live === undefined
          ? yield* store
              .execute({ _tag: 'StopRun', runId, principal: owner })
              .pipe(Effect.as({ tookHold: true, status: 'stopped' } as const))
          : yield* live.stop(owner);
      return tookHold ? new Response(null, { status: 204 }) : runEnded(runId, status);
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

/** The answer to a stop for a Run that has already ended. */
function runEnded(runId: string, status: string): Response {
  return Response.json({ error: `Run ${runId} has already ${status}.` }, { status: 409 });
}

/**
 * Checks a runId before anything is recorded. An empty runId, or one with a
 * carriage return or a line feed, cannot name a Run's live output.
 */
function checkRunId(runId: string): Effect.Effect<void, BadChatRequest> {
  return runId === '' || /[\r\n]/.test(runId)
    ? Effect.fail(
        new BadChatRequest({
          message: 'The runId must not be empty or contain a carriage return or a line feed.',
        }),
      )
    : Effect.void;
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
    const storeContext = yield* threadStoreFor(config);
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

// A delta changes the live indicator, never the event log.
function liveStatus<T extends Exchange>(entry: T) {
  return entry.status === 'thinking' && replying.has(entry.runId)
    ? { ...entry, status: 'replying' as const }
    : entry;
}

export function respondToThreads(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const config = yield* loadConfig;
    const context = yield* threadStoreFor(config);
    const selected = new URL(request.url).searchParams.get('threadId') ?? undefined;
    const store = Context.get(context, ThreadStore);
    // Read the marker before the view, so a racing commit can cause an
    // extra refresh but can never mark stale data as current.
    const id = yield* store.hostedId;
    if (Option.isNone(id)) {
      return yield* new StoreError({ message: 'The Agent has no settings.' });
    }
    const revision = yield* store.revision;
    const tag = createHash('sha256')
      .update(JSON.stringify([id.value, selected, revision, ...replying]))
      .digest('hex');
    const headers = { 'Cache-Control': 'private, no-cache', ETag: '"' + tag + '"' };
    if (request.headers.get('If-None-Match') === headers.ETag) {
      return new Response(null, { status: 304, headers });
    }
    const view = yield* store.chatView(id.value, selected);
    return Response.json(
      {
        topics: view.topics,
        threads: view.threads.map((row) => ({ ...row, latest: liveStatus(row.latest) })),
        transcript: view.transcript.map(liveStatus),
      },
      { headers },
    );
  }).pipe(Effect.catch((error) => serverError(error.message)));
}
