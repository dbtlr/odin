import { createHash, randomUUID } from 'node:crypto';
import {
  ConfigError,
  RequestsUnavailable,
  StoreError,
  ThreadStore,
  answerApproval,
  claimStore,
  runInProgress,
  configuredJudge,
  configuredCompaction,
  configuredNotification,
  connectionPool,
  grantedConnections,
  isPrivateHistory,
  makeRunStop,
  recordRun,
  recoverRuns,
  requestGuidance,
  setUpPolicy,
  startRun,
  storeFilePath,
  textAdapterFor,
  threadStoreLayer,
  toolRegistry,
  toolsBeside,
} from '@odin/core';
import type {
  AgentConfig,
  Approval,
  Command,
  ConnectionPool,
  ContinuedRun,
  DrivenExecutions,
  Exchange,
  Judge,
  MemoryProvider,
  OdinConfig,
  OdinTool,
  RequestDesk,
  RunInForce,
  RunStop,
  RunStopResult,
} from '@odin/core';
import type { AnyTextAdapter } from '@tanstack/ai';
import {
  chatParamsFromRequestBody,
  memoryStream,
  resumeServerSentEventsResponse,
  toServerSentEventsResponse,
} from '@tanstack/ai';
import {
  Cause,
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
  Scope,
  Stream,
} from 'effect';
import { attachmentInputs, snapshotParts, userContent } from './chat-attachments.ts';
import type { Checked } from './chat-attachments.ts';
import { initializeSettings, readSettings, runtimeAgent } from './settings-store.ts';
import type { SavedSettings } from './settings-store.ts';
import { loadConfig } from './config.ts';
import { notifyApprovals, ntfyChannel } from './notifications.ts';
import { openMcpServer } from './mcp-server.ts';
import type { McpServer } from './mcp-server.ts';
import { openMemory } from './memory.ts';
import { odinTools } from './odin-tools.ts';
import { scheduleCatalog, serverScheduler, waitingExecutions } from './schedules.ts';
import type { ServerScheduler } from './schedules.ts';
import { serverVersion } from './server-version.ts';

// The Thread store stays open for the life of the server process.
const serverScope = Scope.makeUnsafe();
let memory: MemoryProvider<never> | undefined;
// The scheduler, once the store is open.
let scheduling: ServerScheduler | undefined;
// Odin's MCP server, once the store is open, when the file names a tool it can serve.
let mcpServer: McpServer | undefined;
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
// The Schedule executions this server process is driving. It survives a module
// reload for the same reason: the reloaded scheduler would otherwise take one
// that is still being driven for one that lost its driver, and run it twice.
const drivingKey = Symbol.for('@odin/odin/driving');
const processGlobal: typeof globalThis & {
  [replyingKey]?: Set<string>;
  [ownRunsKey]?: Set<string>;
  [liveRunsKey]?: Map<string, RunStop>;
  [drivingKey]?: DrivenExecutions;
} = globalThis;
const replying = (processGlobal[replyingKey] ??= new Set<string>());
const ownRuns = (processGlobal[ownRunsKey] ??= new Set<string>());
const liveRuns = (processGlobal[liveRunsKey] ??= new Map<string, RunStop>());
const driving: DrivenExecutions = (processGlobal[drivingKey] ??= new Map());

// The Agent's Connections, started once per process and kept open across
// Runs (docs/configuration.md, "Connections"). Kept on the process for the
// same reason as the Runs above, so a reloaded module does not start a second
// child process for each stdio Connection.
const connectionsKey = Symbol.for('@odin/odin/connections');
const connectionsGlobal: typeof globalThis & { [connectionsKey]?: ConnectionPool } = globalThis;

/**
 * The Agent's Connections under `config`. The first call reads them, logs a
 * warning for each Connection the server cannot read, and keeps the pool for
 * the life of the process; the file is read once, so later calls get it too.
 */
export function connectionsFor(config: OdinConfig): ConnectionPool {
  const kept = connectionsGlobal[connectionsKey];
  if (kept !== undefined) {
    return kept;
  }
  const { connections, warnings } = grantedConnections(config);
  for (const warning of warnings) {
    console.error(warning);
  }
  const pool = connectionPool({ connections, env: process.env, cwd: process.cwd() });
  connectionsGlobal[connectionsKey] = pool;
  return pool;
}

/**
 * Drops a Run's stop handle, unless another Run with the same id has replaced
 * it. A Run whose stream ran has settled its handle by then. One whose start
 * failed has not, so a stop that waits on it learns that the Run is still
 * `running`, and records the stop itself (`respondToStop`).
 */
function forgetLiveRun(runId: string, stop: RunStop): Effect.Effect<void> {
  return Effect.sync(() => {
    if (liveRuns.get(runId) === stop) {
      liveRuns.delete(runId);
      replying.delete(runId);
    }
  }).pipe(Effect.andThen(Deferred.succeed(stop.outcome, 'running')), Effect.asVoid);
}

/** The owner, who is behind every chat Input and every stop so far. */
const owner = { kind: 'owner' } as const;

/**
 * The tools the Agent can call in one Run as it starts or continues: Odin's
 * own, which read and file the Agent's Threads, then the tools of each
 * Connection that answers, with a warning logged for each one left out. The
 * Policy decides each call before it starts.
 */
const serverToolsOf = (
  store: typeof ThreadStore.Service,
  agentName: string,
  run: { readonly threadId: string; readonly runId: string },
  connections: ConnectionPool,
) =>
  Effect.gen(function* () {
    const gathered = yield* connections.tools;
    const saved = yield* readSettings(store);
    const { tools, warnings } = toolsBeside(
      [
        ...odinTools({
          store,
          agentName,
          displayName: saved.identity.name,
          ...run,
          catalog: scheduleCatalog(connections),
        }),
        ...(memory?.tools ?? []),
      ],
      gathered.tools,
    );
    for (const warning of [...gathered.warnings, ...warnings]) {
      console.error(warning);
    }
    return tools;
  });

/**
 * The tools a Policy rule can name, gathered on request as a Run gathers
 * them: Odin's own, then each Connection's that answers, with the usual
 * warning for each one left out. Only their names, Tool classes and
 * Connections are read, so no Thread or Run is bound to them.
 */
export function policyTools(
  config: OdinConfig,
): Effect.Effect<ReadonlyArray<OdinTool>, StoreError> {
  return Effect.gen(function* () {
    const store = Context.get(yield* threadStoreFor(config), ThreadStore);
    const saved = yield* readSettings(store);
    return yield* serverToolsOf(
      store,
      saved.id,
      { threadId: '', runId: '' },
      connectionsFor(config),
    );
  });
}

/** The Judge of a Run of `agent` under `config`, reached through the Agent's provider `provider`. */
function judgeOf(config: OdinConfig, agent: AgentConfig, provider: string): Judge {
  return configuredJudge({ config, agent, provider, env: process.env });
}

/** What is in force for a Run that starts or continues under `saved`. */
function inForceOf(saved: SavedSettings): RunInForce {
  return {
    sections: saved.revisions,
    model: { provider: saved.model.provider, model: saved.model.model },
    serverVersion,
  };
}

/**
 * Claims the Thread store named by the configuration for this process, opens
 * it once, recovers the Runs a stopped server process left `running`, and
 * keeps the store open (docs/thread-store.md, "Recovery at boot"). Requests
 * wait for the recovery. A failed open is tried again by the next request.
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
        message: Predicate.isTagged(cause, 'StoreInUse')
          ? `Another Odin server is using the Thread store at ${file}. Stop that server and try again, or set a different store.file in this server's Odin config and restart it.`
          : Predicate.isTagged(cause, 'StoreTooNew')
            ? `A newer version of Odin has changed the Thread store at ${file}, and this version cannot use it. Stop this server, then run the newer version, or restore a backup from before the update.`
            : `Could not open the Thread store at ${file}. Check that its directory exists and is writable, or set store.file in the Odin config. ${String(cause)}`,
      }),
  });
}

function openAndRecover(config: OdinConfig, file: string) {
  return Effect.gen(function* () {
    // Before the store opens, because opening it already migrates it.
    yield* claimStore(file);
    const scope = yield* Scope.fork(serverScope);
    return yield* Effect.gen(function* () {
      const storeContext = yield* Layer.buildWithScope(threadStoreLayer({ file }), scope);
      const store = Context.get(storeContext, ThreadStore);
      yield* initializeSettings(store, config);
      // Before recovery, so an Approval that a continued Run records is notified too.
      // A section the server cannot read warns, as every configuration warning
      // does, and sends nothing (docs/configuration.md, "Notifications").
      const notification = configuredNotification(config);
      if (notification.warning !== undefined) {
        console.error(notification.warning);
      }
      if (notification.channel !== undefined) {
        yield* notifyApprovals({
          store,
          channel: ntfyChannel(notification.channel, process.env),
          origin: process.env['ODIN_ORIGIN'],
        }).pipe(Scope.provide(scope));
      }
      // Read now, so each Connection the server cannot read warns as the store opens.
      connectionsFor(config);
      // Before recovery, so a continued Run's tool calls are decided under a
      // recorded table. The file's section only sets up a new store.
      yield* setUpPolicy(config.policy).pipe(Effect.provideContext(storeContext));
      const saved = yield* readSettings(store);
      const agent = runtimeAgent(config, saved);
      memory = yield* openMemory(config, file, store, saved.id).pipe(Scope.provide(scope));
      mcpServer = openMcpServer({
        config,
        store,
        agentName: saved.id,
        memory,
        connections: connectionsFor(config),
        requests: requestDesk(config, storeContext),
      });
      const continued = yield* recoverRuns({
        agent,
        inForce: inForceOf(saved),
        newLiveOutputId: () => randomUUID(),
        ownRuns,
      }).pipe(Effect.provideContext(storeContext));
      // This process runs them now, so a second opening of the store leaves them alone.
      for (const { run } of continued) {
        ownRuns.add(run.id);
      }
      // A Run in a Schedule's private history continues under the scheduler.
      const scheduled: Array<ContinuedRun> = [];
      const chats: Array<ContinuedRun> = [];
      for (const run of continued) {
        const thread = Option.getOrUndefined(yield* store.thread(run.run.threadId));
        (thread !== undefined && isPrivateHistory(thread.agentName) ? scheduled : chats).push(run);
      }
      scheduling = yield* serverScheduler({
        bootConfig: config,
        storeContext,
        scope,
        agentName: saved.id,
        connections: connectionsFor(config),
        memory,
        inForceOf,
        liveRuns: {
          register: (runId, stop) => {
            ownRuns.add(runId);
            liveRuns.set(runId, stop);
          },
          forget: (runId, stop) => {
            if (liveRuns.get(runId) === stop) {
              liveRuns.delete(runId);
            }
          },
        },
        driving,
      });
      for (const { run } of scheduled) {
        yield* scheduling.continueExecution(run.threadId);
      }
      yield* Effect.forEach(
        chats,
        (run) =>
          startContinuation({
            agent,
            config,
            judge: agent === undefined ? undefined : judgeOf(config, agent, saved.model.provider),
            provider: saved.model.provider,
            continued: run,
            storeContext,
            connections: connectionsFor(config),
          }),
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
 * Starts a Run that recovery continued, under its own id and with no client
 * attached, from the step after its last recorded one, and waits until its
 * first chunk is in its new live output. A Run that cannot continue is
 * recorded as failed with what to fix.
 */
function startContinuation({
  agent,
  judge,
  config,
  provider,
  continued,
  storeContext,
  connections,
}: {
  readonly agent: AgentConfig | undefined;
  readonly config: OdinConfig;
  /** The Judge of the Run's reviewed calls, when the Agent can run. */
  readonly judge: Judge | undefined;
  readonly provider: string;
  readonly continued: ContinuedRun;
  readonly storeContext: Context.Context<ThreadStore>;
  readonly connections: ConnectionPool;
}): Effect.Effect<void> {
  const retry = continued.run;
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    if (!agent || !judge) {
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
      judge,
      config,
      provider,
      threadId: retry.threadId,
      runId: retry.id,
      liveOutputId: retry.liveOutput,
      step: continued.step + 1,
      stop,
      storeContext,
      connections,
    }).pipe(Effect.onError(() => forgetLiveRun(retry.id, stop)));
    yield* pullRun(response);
  }).pipe(
    Effect.provideContext(storeContext),
    Effect.catch((error) =>
      Effect.sync(() => console.error(`Could not continue the Run ${retry.id}:`, error)),
    ),
  );
}

/**
 * Runs a Run that has no client: reading its response is what pulls it, as a
 * client would. Its first chunk is in the live output once this returns.
 */
function pullRun(response: Response): Effect.Effect<void> {
  return Effect.promise(async () => {
    const reader = response.body?.getReader();
    if (reader !== undefined) {
      await reader.read();
      void drain(reader);
    }
  });
}

/**
 * Records a Request with the command `commandOf` makes, or one run again, and
 * starts its Run with no client attached (docs/thread-store.md, "Requests").
 * Nothing is recorded when the Agent cannot run. What it returns starts the
 * Run and ends once its live output has begun. A Run that cannot start is
 * recorded as failed, or as stopped when a Stop was waiting, because nobody is
 * there to see it stay running.
 */
function recordRequest(
  config: OdinConfig,
  storeContext: Context.Context<ThreadStore>,
  commandOf: (request: {
    readonly agentName: string;
    readonly runId: string;
    readonly inForce: RunInForce;
  }) => Extract<Command, { _tag: 'SendRequest' | 'RunRequestAgain' }>,
  runId: string,
) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const saved = yield* readSettings(store);
    const { provider } = saved.model;
    const agent = runtimeAgent(config, saved);
    if (!agent) {
      return yield* new ConfigError({ message: missingProvider(provider) });
    }
    const adapter = yield* textAdapterFor({ model: agent.model, env: process.env });
    const stop = yield* makeRunStop;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    // Before the Run is recorded, for the reasons a chat message's is.
    ownRuns.add(runId);
    if (!liveRuns.has(runId)) {
      liveRuns.set(runId, stop);
    }
    const recorded = yield* store
      .execute(commandOf({ agentName: agent.name, runId, inForce: inForceOf(saved) }))
      .pipe(Effect.onError(() => forgetLiveRun(runId, stop)));
    const threadId = recorded.flatMap(({ event }) =>
      event._tag === 'RunStarted' ? [event.threadId] : [],
    )[0];
    if (threadId === undefined) {
      return yield* new StoreError({ message: `The Request's Run ${runId} was not recorded.` });
    }
    return streamRun({
      agent,
      adapter,
      config,
      judge: judgeOf(config, agent, provider),
      provider,
      threadId,
      runId,
      stop,
      storeContext,
      connections: connectionsFor(config),
    }).pipe(
      Effect.flatMap(pullRun),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          console.error(`Could not start the Run ${runId} of a Request:`, Cause.pretty(cause));
          yield* forgetLiveRun(runId, stop);
          if (yield* Deferred.isDone(stop.requested)) {
            // The stop that waited records how the Run ends.
            return;
          }
          yield* store.execute({
            _tag: 'FailRun',
            runId,
            reason: 'Odin could not start this reply. The Odin server’s log says why.',
          });
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => console.error(`Could not record that ${runId} failed:`, error.message)),
      ),
    );
  }).pipe(Effect.provideContext(storeContext));
}

/** Records and starts the Requests that Callers send. */
function requestDesk(config: OdinConfig, storeContext: Context.Context<ThreadStore>): RequestDesk {
  return {
    send: ({ keyHash, text, continues }) =>
      Effect.gen(function* () {
        const requestId = randomUUID();
        const start = yield* recordRequest(
          config,
          storeContext,
          (request) => ({
            _tag: 'SendRequest',
            requestId,
            keyHash,
            threadId: randomUUID(),
            inputId: randomUUID(),
            text,
            ...(continues !== undefined && { continues }),
            ...request,
          }),
          randomUUID(),
        );
        // The Caller has its id now, and the Run goes on without it.
        void Effect.runPromise(start);
        return requestId;
      }).pipe(
        Effect.catchTag('ConfigError', ({ message }) =>
          Effect.fail(new RequestsUnavailable({ message })),
        ),
        // A Caller that disconnects cannot leave a recorded Run that never starts.
        Effect.uninterruptible,
      ),
  };
}

const AgainRequest = Schema.Struct({
  threadId: Schema.String,
  inputId: Schema.String,
  runId: Schema.String,
});
const decodeAgainRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(AgainRequest));

/**
 * Answers the owner's Run again on a Request (docs/thread-store.md, "Request
 * commands"): sends it once more under its Caller, and answers once the new
 * Run's first chunk is in its live output.
 */
export function respondToRunAgain(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const malformed = new BadChatRequest({
      message: 'Run again is JSON that names the threadId, the inputId and a new runId, as text.',
    });
    const body = yield* Effect.tryPromise({ try: () => request.text(), catch: () => malformed });
    const { threadId, inputId, runId } = yield* decodeAgainRequest(body).pipe(
      Effect.mapError(() => malformed),
    );
    yield* checkRunId(runId);
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreFor(config);
    const start = yield* recordRequest(
      config,
      storeContext,
      ({ inForce }) => ({
        _tag: 'RunRequestAgain',
        threadId,
        inputId,
        newInputId: randomUUID(),
        runId,
        inForce,
      }),
      runId,
    );
    yield* start;
    return Response.json({ activeRun: { runId, run: runId } });
  }).pipe(
    Effect.uninterruptible,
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

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    while (!(await reader.read()).done) {
      // The chunks go to the Run's live output; nobody reads them here.
    }
  } catch (error) {
    console.error('A continued Run stopped streaming:', error);
  }
}

/**
 * Opens the Thread store as the server entry loads, which recovers the Runs a
 * stopped process left `running`. A failure is logged and the server keeps
 * running; the next request that needs the store tries again.
 */
export function openThreadStoreAtBoot(): Promise<void> {
  return Effect.runPromise(Effect.asVoid(openedThreadStore()));
}

// Why the store last failed to open, so that health checks do not repeat it in the log.
let loggedFailure: string | undefined;

/**
 * The Thread store, opened if it is not open, or none when it does not open.
 * Logs why it does not, unless that was also the last reason.
 */
export function openedThreadStore(): Effect.Effect<Option.Option<typeof ThreadStore.Service>> {
  return loadConfig.pipe(
    Effect.flatMap(threadStoreFor),
    Effect.map((context) => Option.some(Context.get(context, ThreadStore))),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (error.message !== loggedFailure) {
          loggedFailure = error.message;
          console.error(`Odin could not open its Thread store: ${error.message}`);
        }
        return Option.none();
      }),
    ),
  );
}

/** Answers a health check (docs/configuration.md, "Health"). */
export function respondToHealth(): Effect.Effect<Response> {
  return openedThreadStore().pipe(
    Effect.map(Option.isSome),
    Effect.map((open) =>
      Response.json(
        { status: open ? 'ok' : 'unavailable', version: serverVersion },
        { status: open ? 200 : 503, headers: { 'cache-control': 'no-store' } },
      ),
    ),
  );
}

/**
 * Starts the model on a Thread's stored messages for a recorded Run, records
 * the Run as it streams, as step `step`, and answers with its live
 * output `liveOutputId`: a client that disconnects detaches, and
 * the Run keeps going until the model finishes or `stop` stops it. The Run's
 * stop handle is dropped when its stream ends.
 */
function streamRun({
  agent,
  adapter,
  judge,
  config,
  provider,
  threadId,
  runId,
  liveOutputId = runId,
  step = 1,
  stop,
  storeContext,
  connections,
}: {
  readonly agent: AgentConfig;
  readonly adapter: AnyTextAdapter;
  readonly config: OdinConfig;
  /** The Judge of the calls the Policy marks review. */
  readonly judge: Judge;
  /** The configured name of the provider the Agent's model is reached through. */
  readonly provider: string;
  readonly threadId: string;
  readonly runId: string;
  readonly liveOutputId?: string;
  readonly step?: number;
  readonly stop: RunStop;
  readonly storeContext: Context.Context<ThreadStore>;
  /** The Agent's Connections, whose tools the Run offers beside Odin's own. */
  readonly connections: ConnectionPool;
}): Effect.Effect<Response, StoreError> {
  return Effect.gen(function* () {
    const serverTools = toolRegistry(
      yield* serverToolsOf(
        Context.get(storeContext, ThreadStore),
        agent.name,
        { threadId, runId },
        connections,
      ),
    );
    const recalled = memory ? yield* memory.recall : '';
    const principal = yield* Context.get(storeContext, ThreadStore).runPrincipal(runId);
    const ofRequest = Option.exists(principal, ({ kind }) => kind === 'caller');
    const replyAgent = {
      ...agent,
      instructions: [
        agent.instructions,
        ...(ofRequest ? [requestGuidance] : []),
        ...(recalled ? [recalled] : []),
      ].join('\n\n'),
    };
    const run = recordRun({
      runId,
      threadId,
      step,
      model: { provider, model: agent.model.model },
      tools: serverTools,
      judge,
      compaction: {
        ...configuredCompaction({ config, agent, provider, env: process.env }),
        instructions: replyAgent.instructions,
      },
      chunks: (wrapFetch, messages) =>
        startRun({
          agent: replyAgent,
          adapter,
          messages,
          threadId,
          runId,
          tools: serverTools,
          wrapFetch,
        }),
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
      durability: { adapter: memoryStream({ runId: liveOutputId }) },
    });
  });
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
    const newest = params.messages.findLast((message) => message.role === 'user');
    if (newest === undefined) {
      return yield* new BadChatRequest({ message: 'The request has no user message.' });
    }
    const content = yield* checked(userContent('parts' in newest ? newest.parts : newest.content));
    if (content.text === '' && content.attachments.length === 0) {
      return yield* new BadChatRequest({ message: 'A message needs text or an attachment.' });
    }
    yield* checkRunId(params.runId);
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreFor(config);
    const saved = yield* readSettings(Context.get(storeContext, ThreadStore));
    const attachments = yield* checked(attachmentInputs(content.attachments, saved.identity.name));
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
            input: { kind: 'chat', text: content.text },
            attachments,
          },
          { _tag: 'StartRun', threadId, runId, inputId, inForce: inForceOf(saved) },
        ]);
        return yield* streamRun({
          agent,
          adapter,
          config,
          judge: judgeOf(config, agent, saved.model.provider),
          provider: saved.model.provider,
          threadId,
          runId,
          stop,
          storeContext,
          connections: connectionsFor(config),
        });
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
      if (!runInProgress(run.status)) {
        return runEnded(runId, run.status);
      }
      // A Run that no server process is running has nothing to abort: one
      // that waits for the owner holds no process.
      const live = liveRuns.get(runId);
      // A live Run records its own failure when its stop cannot be recorded.
      // With no process running the Run, that is done here, so that it does not
      // block its Thread. A waiting Run stays as it is: only Stop ends it.
      const failUnstopped = (reason: string) =>
        store
          .execute({ _tag: 'FailRun', runId, reason })
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                console.error(`Could not record that ${runId} failed:`, error.message),
              ),
            ),
          );
      const stopWithoutProcess = (current: RunStopResult['status']) =>
        store.execute({ _tag: 'StopRun', runId, principal: owner }).pipe(
          Effect.as({ tookHold: true, status: 'stopped' } as const),
          Effect.tapErrorTag('StoreError', (error) =>
            current === 'running' ? failUnstopped(error.message) : Effect.void,
          ),
        );
      const stopped =
        live !== undefined ? yield* live.stop(owner) : yield* stopWithoutProcess(run.status);
      // A Run that parked, or whose start failed, before the stop took hold has
      // no process left to stop it.
      const { tookHold, status } = runInProgress(stopped.status)
        ? yield* stopWithoutProcess(stopped.status)
        : stopped;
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

/** The value of a checked request part, or a 400 with the sentence that refuses it. */
function checked<A>(result: Checked<A>): Effect.Effect<A, BadChatRequest> {
  return result.ok
    ? Effect.succeed(result.value)
    : Effect.fail(new BadChatRequest({ message: result.reason }));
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
      const interrupts = yield* waitingApprovals(threadId);
      return Response.json({
        // A tool call's result, and a reply that only called tools, are not chat messages.
        messages: messages.flatMap((message) =>
          message.role === 'tool' || (message.role === 'assistant' && message.text === '')
            ? []
            : [{ id: String(message.sequence), role: message.role, parts: snapshotParts(message) }],
        ),
        // The chat client joins `runId`, so it names the live output to follow.
        activeRun: Option.match(running, {
          onNone: () => null,
          onSome: (run) => ({ runId: run.liveOutput, run: run.id }),
        }),
        interrupts,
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
 * The Approvals a Thread's waiting Run waits on, in the shape of the chat
 * client's pending interrupts (docs/thread-store.md, "Loading a Thread"), or
 * null when no Run of the Thread waits.
 */
function waitingApprovals(threadId: string) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const waiting = (yield* store.approvals(threadId)).filter(
      ({ state }) => state.kind === 'waiting',
    );
    const runId = waiting[0]?.runId;
    const run = runId === undefined ? undefined : Option.getOrUndefined(yield* store.run(runId));
    if (run?.status !== 'waiting') {
      return null;
    }
    return {
      runId: run.id,
      pending: waiting.filter((approval) => approval.runId === run.id).map(pendingApproval),
    };
  });
}

/** One waiting Approval as a pending AG-UI interrupt, with Odin's fields in its metadata. */
function pendingApproval(approval: Approval) {
  return {
    id: approval.id,
    reason: 'approval',
    message: approval.text.request,
    toolCallId: approval.toolCallId,
    metadata: {
      toolName: approval.toolName,
      request: approval.text.request,
      approve: approval.text.approve,
      deny: approval.text.deny,
      why: approval.why,
      requestedAt: approval.requestedAt,
    },
  };
}

const AnswerRequest = Schema.Struct({
  threadId: Schema.String,
  approvalId: Schema.String,
  answer: Schema.Literals(['approved', 'declined']),
});
const decodeAnswerRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(AnswerRequest));

/**
 * Answers the owner's answer to an Approval (docs/thread-store.md, "Waiting
 * for the owner"): records it, and when it answers the last Approval its Run
 * waits on, continues the Run in this request, under the Agent settings in
 * force now, deciding each call under the Policy table in force when it is
 * decided, and answers once the continuation's first chunk is in its new live
 * output. Nothing is recorded when the Agent cannot run.
 */
export function respondToApproval(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const notAnAnswer = new BadChatRequest({
      message:
        'An answer is JSON that names the threadId and the approvalId as text, and an answer of approved or declined.',
    });
    const body = yield* Effect.tryPromise({ try: () => request.text(), catch: () => notAnAnswer });
    const { threadId, approvalId, answer } = yield* decodeAnswerRequest(body).pipe(
      Effect.mapError(() => notAnAnswer),
    );
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreFor(config);
    return yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const saved = yield* readSettings(store);
      const approval = Option.getOrUndefined(yield* store.approval(approvalId));
      const thread = Option.getOrUndefined(yield* store.thread(threadId));
      // An Approval of a Schedule's execution lives in its private history,
      // and the scheduler continues the execution.
      const execution =
        thread !== undefined && isPrivateHistory(thread.agentName)
          ? Option.getOrUndefined(yield* store.execution(threadId))
          : undefined;
      if (approval?.threadId === threadId && execution !== undefined && scheduling !== undefined) {
        const continued = yield* answerApproval({
          approvalId,
          answer,
          principal: owner,
          inForce: inForceOf(saved),
          newLiveOutputId: () => randomUUID(),
        });
        if (Option.isSome(continued)) {
          yield* scheduling.continueExecution(execution.id);
        }
        return Response.json({ activeRun: null, execution: execution.id });
      }
      if (approval?.threadId !== threadId || thread?.agentName !== saved.id) {
        return Response.json(
          { error: `Thread ${threadId} has no Approval ${approvalId}.` },
          { status: 404 },
        );
      }
      const agent = runtimeAgent(config, saved);
      if (!agent) {
        return yield* new ConfigError({ message: missingProvider(saved.model.provider) });
      }
      // Checked before the answer is recorded, so a missing key records nothing.
      yield* textAdapterFor({ model: agent.model, env: process.env });
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      // Recorded before the answer, so recovery never takes the continued Run
      // for one that a stopped process left behind.
      ownRuns.add(approval.runId);
      const continued = yield* answerApproval({
        approvalId,
        answer,
        principal: owner,
        inForce: inForceOf(saved),
        newLiveOutputId: () => randomUUID(),
      });
      if (Option.isNone(continued)) {
        return Response.json({ activeRun: null });
      }
      const { run } = continued.value;
      yield* startContinuation({
        agent,
        config,
        judge: judgeOf(config, agent, saved.model.provider),
        provider: saved.model.provider,
        continued: continued.value,
        storeContext,
        connections: connectionsFor(config),
      });
      return Response.json({ activeRun: { runId: run.liveOutput, run: run.id } });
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
 * Serves a Run's live output (docs/thread-store.md, "Following a Run"): from
 * the offset in Last-Event-ID, or else in `?offset`, to the Run's last chunk.
 * It records nothing and never starts the model.
 */
function followRun(request: Request): Response {
  return resumeServerSentEventsResponse({ adapter: memoryStream(request) });
}

/**
 * Odin's MCP server, or undefined when it serves no tools. With no `mcp`
 * section it does not need the store, so a store that cannot open changes
 * nothing.
 */
export function mcpServerFor(config: OdinConfig) {
  return Effect.gen(function* () {
    if (config.mcp !== undefined) {
      yield* threadStoreFor(config);
    }
    return mcpServer;
  });
}

/** Answers a Caller's request (docs/configuration.md, "Odin's MCP server"), or 404 when Odin serves no tools. */
export function respondToMcp(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const server = yield* mcpServerFor(yield* loadConfig);
    return server === undefined
      ? Response.json({ error: 'Odin serves no tools to Callers.' }, { status: 404 })
      : yield* server.answer(request);
  }).pipe(Effect.catch((error) => serverError(error.message)));
}

function serverError(message: string): Effect.Effect<Response> {
  return Effect.sync(() => {
    console.error(message);
    return Response.json({ error: message }, { status: 500 });
  });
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
    // Pairing requests live in memory, so no event marks a change of them.
    const pairing = (yield* mcpServer?.pairing.waiting ?? Effect.succeed([])).map(
      ({ id: requestId, name, requestedAt }) => ({ id: requestId, name, requestedAt }),
    );
    const tag = createHash('sha256')
      .update(JSON.stringify([id.value, selected, revision, pairing, ...replying]))
      .digest('hex');
    const headers = { 'Cache-Control': 'private, no-cache', ETag: '"' + tag + '"' };
    if (request.headers.get('If-None-Match') === headers.ETag) {
      return new Response(null, { status: 304, headers });
    }
    const view = yield* store.chatView(id.value, selected);
    return Response.json(
      {
        topics: view.topics,
        threads: view.threads.map((row) =>
          row.latest === undefined ? row : { ...row, latest: liveStatus(row.latest) },
        ),
        transcript: view.transcript.map(liveStatus),
        reports: view.reports,
        // Executions waiting for the owner, which the list's Schedules entry counts.
        schedulesWaiting: yield* waitingExecutions(store),
        // Pairing requests waiting for the owner, which the list shows in Needs you.
        pairing,
      },
      { headers },
    );
  }).pipe(Effect.catch((error) => serverError(error.message)));
}
