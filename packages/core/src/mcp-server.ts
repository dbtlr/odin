import { randomUUID } from 'node:crypto';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import type { CallToolResult, StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { convertSchemaToJsonSchema } from '@tanstack/ai';
import type { SchemaInput } from '@tanstack/ai';
import { Cause, Clock, Effect, Option, Result, Schema } from 'effect';
import type { OdinConfig } from './agent-config.ts';
import type { CallerRecord } from './callers/decide.ts';
import { hashOf } from './callers/pairing.ts';
import { decidePolicy } from './policy.ts';
import type { PolicyDecision, PolicyRuleRef } from './policy.ts';
import { sendRequestName } from './requests/names.ts';
import { requestTools } from './requests/tools.ts';
import type { RequestDesk, RequestTool } from './requests/tools.ts';
import { StoreError } from './thread-store/store.ts';
import type { ThreadStore } from './thread-store/store.ts';
import type { CommandRejected } from './thread-store/decider.ts';
import { toolResultText } from './tools.ts';
import type { OdinTool } from './tools.ts';

// Odin's MCP server (docs/configuration.md, "Odin's MCP server"): the tools
// the configuration names, served to paired Callers from the same definitions
// the Agent calls. Each direct call is decided and recorded
// (docs/thread-store.md, "Direct calls").

/**
 * The tools Odin can serve, each a read of the hosted Agent's own data that
 * needs no Thread or Run. A new tool is served only once it is added here and
 * to docs/configuration.md, which says what each one returns.
 */
export const servableTools: ReadonlySet<string> = new Set([
  'search_history',
  'list_threads',
  'read_thread',
  'list_schedules',
  'schedule_history',
  'read_brief',
  'search_memory',
  'read_memory',
  'read_memory_profile',
  'hindsight_recall',
  'hindsight_reflect',
]);

// A Connection can list a tool whose full name is one of these, such as the
// tool `recall` of a Connection named `hindsight`.
const canServe = (tool: OdinTool) =>
  servableTools.has(tool.name) && tool.toolClass === 'read' && tool.connection === undefined;

/** The tools Callers can be granted, and what to warn of in the section that names them. */
export interface ServedTools {
  readonly tools: ReadonlyArray<OdinTool>;
  /** Whether Callers can be granted Requests, which the section names as `send_request`. */
  readonly requests: boolean;
  readonly warnings: ReadonlyArray<string>;
}

const decodeSection = Schema.decodeUnknownResult(
  Schema.Struct({ tools: Schema.Array(Schema.String) }),
  { onExcessProperty: 'error', errors: 'all' },
);

/**
 * The tools of `available` that the file's `mcp` section names and Odin can
 * serve, with a warning for each other name, or for a section it cannot read,
 * which serves nothing. A bad section never fails the file.
 */
export function servedTools(
  config: Pick<OdinConfig, 'mcp'>,
  available: ReadonlyArray<OdinTool>,
): ServedTools {
  if (config.mcp === undefined) {
    return { tools: [], requests: false, warnings: [] };
  }
  const section = decodeSection(config.mcp);
  if (Result.isFailure(section)) {
    return {
      tools: [],
      requests: false,
      warnings: [
        `The mcp section cannot be read, so Odin serves no tools to Callers until it is fixed:\n${section.failure.message}`,
      ],
    };
  }
  const tools: Array<OdinTool> = [];
  const warnings: Array<string> = [];
  const names = new Set(section.success.tools);
  const requests = names.delete(sendRequestName);
  for (const name of names) {
    const tool = available.find((each) => each.name === name && canServe(each));
    if (tool === undefined) {
      warnings.push(
        `The mcp section names the tool ${name}, which Odin cannot serve to Callers, so it is left out. docs/configuration.md lists the tools it can serve.`,
      );
    } else {
      tools.push(tool);
    }
  }
  return { tools, requests, warnings };
}

const textResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] });
const errorResult = (text: string): CallToolResult => ({ ...textResult(text), isError: true });

const ruleText = (rule: PolicyRuleRef) =>
  rule.source === 'file' ? `the Policy’s rule ${rule.rule}` : `the default row ${rule.row}`;

const noPolicyTable = new StoreError({
  message: 'Thread store: no Policy table is recorded, so no direct call can be decided.',
});

/** One direct call: the Caller's name, the hash of the key it sent, the tool and its arguments. */
interface DirectCall {
  readonly name: string;
  readonly keyHash: string;
  readonly tool: OdinTool;
  readonly argumentsText: string;
}

/**
 * Decides one direct call under the Policy table in force and records the
 * decision. The store checks the key, the grant and the table again as it
 * records, so a newer table decides the call again, and a revocation or a
 * change of tools that came first fails with its sentence.
 */
function decideCall(
  { name, keyHash, tool, argumentsText }: DirectCall,
  callId: string,
  store: CallStore,
): Effect.Effect<PolicyDecision, CommandRejected | StoreError> {
  return Effect.gen(function* () {
    const recorded = yield* store.policyTable;
    if (Option.isNone(recorded)) {
      return yield* noPolicyTable;
    }
    const { table, tableId } = recorded.value;
    const decision = decidePolicy({ table, principal: { kind: 'caller', name }, tool });
    yield* store.execute({
      _tag: 'DecideDirectCall',
      callId,
      keyHash,
      tool: tool.name,
      toolClass: tool.toolClass,
      arguments: argumentsText,
      tableId,
      ...decision,
    });
    return decision;
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === 'CommandRejected' && error.rule === 'PolicyTableNotRecorded',
    }),
  );
}

/** Runs an allowed call's tool. A failure of any kind but an interruption is a result too. */
function runTool({ name, tool, argumentsText }: DirectCall) {
  return Effect.gen(function* () {
    const { run } = yield* tool.prepare(argumentsText);
    return { outcome: 'returned' as const, content: toolResultText(yield* run) };
  }).pipe(
    Effect.catchTag('ToolError', ({ message }) =>
      Effect.succeed({ outcome: 'failed' as const, content: message }),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.sync(() => {
            console.error(`Odin could not run ${tool.name} for ${name}:`, Cause.pretty(cause));
            return { outcome: 'failed' as const, content: couldNotRun(tool) };
          }),
    ),
  );
}

const couldNotRun = (tool: OdinTool) =>
  `Odin could not run ${tool.name}. The Odin server’s log says what went wrong.`;

/**
 * Answers one direct call: decides it, logs and records the decision, runs
 * the tool only on `allow`, and records what the Caller is sent before it is
 * sent. The call belongs to no Run, so nothing can wait for the Judge or the
 * owner. An interrupted call keeps its decision and no end.
 */
function answerCall(call: DirectCall, store: CallStore) {
  const { name, tool } = call;
  return Effect.gen(function* () {
    const callId = randomUUID();
    const { outcome, rule, raisedForUnreadableRule } = yield* decideCall(call, callId, store);
    const raised = raisedForUnreadableRule
      ? ', raised because a rule in the Policy cannot be read'
      : '';
    console.error(`${name} called ${tool.name}: ${outcome}, by ${ruleText(rule)}${raised}.`);
    if (outcome !== 'allow') {
      return errorResult(
        raisedForUnreadableRule
          ? `Odin did not run ${tool.name}: a rule in its Policy cannot be read, so the Policy answers ${outcome}, and a direct call runs only on allow. The owner must fix or remove that rule.`
          : `Odin did not run ${tool.name}: its Policy answers ${outcome}, and a direct call runs only on allow.`,
      );
    }
    const startedAt = yield* Clock.currentTimeMillis;
    const result = yield* runTool(call);
    const durationMs = (yield* Clock.currentTimeMillis) - startedAt;
    yield* store.execute({ _tag: 'EndDirectCall', name, callId, durationMs, ...result });
    return result.outcome === 'returned' ? textResult(result.content) : errorResult(result.content);
  }).pipe(
    // The key was revoked or the tool taken away after the request arrived.
    Effect.catchTag('CommandRejected', ({ message }) => Effect.succeed(errorResult(message))),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.sync(() => {
            console.error(
              `Odin could not answer ${name}’s call to ${tool.name}:`,
              Cause.pretty(cause),
            );
            return errorResult(couldNotRun(tool));
          }),
    ),
  );
}

const isJsonObject = Schema.is(Schema.JsonObject);

/**
 * A tool's input as the MCP library takes it: the JSON Schema the Agent's
 * model is offered. Whether the arguments fit is left to the tool itself, so a
 * client and the Agent are told the same.
 */
function clientInput(inputSchema: SchemaInput): StandardSchemaWithJSON<Schema.JsonObject> {
  const converted = convertSchemaToJsonSchema(inputSchema);
  // An input with no fields converts to a schema with no type, and MCP requires an object.
  const listed =
    converted?.type === 'object' ? { ...converted } : { type: 'object', properties: {} };
  const jsonSchema = () => listed;
  return {
    '~standard': {
      version: 1,
      vendor: 'odin',
      validate: (value) =>
        isJsonObject(value)
          ? { value }
          : { issues: [{ message: 'The arguments must be a JSON object.' }] },
      jsonSchema: { input: jsonSchema, output: jsonSchema },
    },
  };
}

/** What answering a direct call reads and records. */
type CallStore = Pick<
  typeof ThreadStore.Service,
  'policyTable' | 'execute' | 'callerByKey' | 'request' | 'requests' | 'subscribe'
>;

// The descriptions are written for the Agent, whose “you” a client would take for itself.
const instructions =
  'These tools read what the Agent hosted by this Odin server keeps, and send it Requests. “The owner” is the person the Agent works for. In the descriptions of send_request and read_reply, “you” is the client that calls them. In every other description, “you” and “your” mean that Agent.';

const bearer = /^Bearer +(\S+)$/i;

/** A Caller as a request shows it, with the hash of the key it sent. */
interface AuthenticatedCaller {
  readonly caller: CallerRecord;
  readonly keyHash: string;
}

/** The Caller whose current key the request carries. */
function callerOf(request: Request, store: CallStore) {
  const key = bearer.exec(request.headers.get('authorization') ?? '')?.[1];
  if (key === undefined) {
    return Effect.succeedNone;
  }
  const keyHash = hashOf(key);
  return Effect.map(
    store.callerByKey(keyHash),
    Option.map((caller): AuthenticatedCaller => ({ caller, keyHash })),
  );
}

const noCaller = () =>
  Response.json(
    {
      error:
        'Send the key of a paired Caller as “Authorization: Bearer <key>”. To get a key, pair this project with Odin.',
    },
    { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } },
  );

/**
 * Answers one call of a tool for Requests. A refusal tells the Caller why. Any
 * other failure is logged, and the Caller is told only that Odin could not.
 */
function answerRequestCall(
  tool: RequestTool,
  caller: { readonly name: string; readonly keyHash: string },
  argumentsText: string,
) {
  return tool.call(caller, argumentsText).pipe(
    Effect.map(textResult),
    Effect.catchTags({
      RequestRefused: ({ message }) => Effect.succeed(errorResult(message)),
      CommandRejected: ({ message }) => Effect.succeed(errorResult(message)),
    }),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.sync(() => {
            console.error(
              `Odin could not answer ${caller.name}’s call to ${tool.name}:`,
              Cause.pretty(cause),
            );
            return errorResult(
              `Odin could not run ${tool.name}. The owner can see why in the Odin server’s log.`,
            );
          }),
    ),
  );
}

/**
 * Serves `tools` over Streamable HTTP to paired Callers, each of which lists
 * and calls only those it was granted. With `requests`, a Caller granted
 * Requests also gets the two tools for them. Each request is answered on its own,
 * so a client keeps no session here.
 */
export function mcpHandler({
  tools,
  requests,
  store,
  version,
}: {
  readonly tools: ReadonlyArray<OdinTool>;
  readonly requests?: RequestDesk;
  readonly store: CallStore;
  readonly version: string;
}): (request: Request) => Effect.Effect<Response, StoreError> {
  const registered = tools.map((tool) => ({
    tool,
    inputSchema: clientInput(tool.inputSchema),
  }));
  const forRequests = (requests === undefined ? [] : requestTools(requests, store)).map((tool) => ({
    tool,
    inputSchema: clientInput(tool.inputSchema),
  }));
  // The library passes authInfo from the request to this factory: the
  // Caller's name, the hash of its key, never the key, and its grants.
  const handler = createMcpHandler(({ authInfo }) => {
    const server = new McpServer({ name: 'odin', version }, { instructions });
    for (const { tool, inputSchema } of registered) {
      if (authInfo === undefined || !authInfo.scopes.includes(tool.name)) {
        continue;
      }
      const { clientId: name, token: keyHash } = authInfo;
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema },
        (args, { mcpReq }) =>
          Effect.runPromise(
            answerCall({ name, keyHash, tool, argumentsText: JSON.stringify(args) }, store),
            { signal: mcpReq.signal },
          ),
      );
    }
    if (authInfo?.scopes.includes(sendRequestName)) {
      const caller = { name: authInfo.clientId, keyHash: authInfo.token };
      for (const { tool, inputSchema } of forRequests) {
        server.registerTool(
          tool.name,
          { description: tool.description, inputSchema },
          (args, { mcpReq }) =>
            Effect.runPromise(answerRequestCall(tool, caller, JSON.stringify(args)), {
              signal: mcpReq.signal,
            }),
        );
      }
    }
    return server;
  });
  return (request) =>
    Effect.flatMap(
      callerOf(request, store),
      Option.match({
        onNone: () => Effect.sync(noCaller),
        onSome: ({ caller, keyHash }) =>
          Effect.promise(() =>
            handler.fetch(request, {
              authInfo: { token: keyHash, clientId: caller.name, scopes: [...caller.tools] },
            }),
          ),
      }),
    );
}
