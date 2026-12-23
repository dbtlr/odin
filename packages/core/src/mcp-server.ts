import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import type { CallToolResult, StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { convertSchemaToJsonSchema } from '@tanstack/ai';
import { Cause, Effect, Option, Result, Schema } from 'effect';
import type { OdinConfig } from './agent-config.ts';
import { decidePolicy } from './policy.ts';
import type { PolicyRuleRef } from './policy.ts';
import { StoreError } from './thread-store/store.ts';
import type { ThreadStore } from './thread-store/store.ts';
import { toolResultText } from './tools.ts';
import type { OdinTool } from './tools.ts';

// Odin's MCP server (docs/configuration.md, "Odin's MCP server"): the tools
// the configuration names, served to MCP clients outside Odin from the same
// definitions the Agent calls.

/**
 * The tools Odin can serve, each a read of the hosted Agent's own data that
 * needs no Thread or Run. A new tool is served only once it is added here and
 * to docs/configuration.md, which says what each one returns.
 */
const servable: ReadonlySet<string> = new Set([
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
  servable.has(tool.name) && tool.toolClass === 'read' && tool.connection === undefined;

/** The tools served to MCP clients, and what to warn of in the section that names them. */
export interface ServedTools {
  readonly tools: ReadonlyArray<OdinTool>;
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
    return { tools: [], warnings: [] };
  }
  const section = decodeSection(config.mcp);
  if (Result.isFailure(section)) {
    return {
      tools: [],
      warnings: [
        `The mcp section cannot be read, so Odin serves no tools to MCP clients until it is fixed:\n${section.failure.message}`,
      ],
    };
  }
  const tools: Array<OdinTool> = [];
  const warnings: Array<string> = [];
  for (const name of new Set(section.success.tools)) {
    const tool = available.find((each) => each.name === name && canServe(each));
    if (tool === undefined) {
      warnings.push(
        `The mcp section names the tool ${name}, which Odin cannot serve to MCP clients, so it is left out. docs/configuration.md lists the tools it can serve.`,
      );
    } else {
      tools.push(tool);
    }
  }
  return { tools, warnings };
}

const textResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] });
const errorResult = (text: string): CallToolResult => ({ ...textResult(text), isError: true });

const ruleText = (rule: PolicyRuleRef) =>
  rule.source === 'file' ? `the Policy’s rule ${rule.rule}` : `the default row ${rule.row}`;

const noPolicyTable = new StoreError({
  message:
    'Thread store: no Policy table is recorded, so no call from an MCP client can be decided.',
});

/**
 * Answers one call: decides it under the Policy table in force, as a Caller
 * with no name, logs the decision, and runs the tool only on `allow`. The call
 * belongs to no Run, so nothing can wait for the Judge or the owner.
 */
function answerCall(tool: OdinTool, argumentsText: string, store: PolicyStore) {
  return Effect.gen(function* () {
    const recorded = yield* store.policyTable;
    if (Option.isNone(recorded)) {
      return yield* noPolicyTable;
    }
    const { outcome, rule } = decidePolicy({
      table: recorded.value.table,
      principal: { kind: 'caller' },
      tool,
    });
    console.error(`An MCP client called ${tool.name}: ${outcome}, by ${ruleText(rule)}.`);
    if (outcome !== 'allow') {
      return errorResult(
        `Odin did not run ${tool.name}: its Policy answers ${outcome}, and a call from an MCP client runs only on allow.`,
      );
    }
    const { run } = yield* tool.prepare(argumentsText);
    return textResult(toolResultText(yield* run));
  }).pipe(
    Effect.catchTag('ToolError', ({ message }) => Effect.succeed(errorResult(message))),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.sync(() => {
            console.error(`Odin could not answer an MCP client’s call to ${tool.name}:`, cause);
            return errorResult(
              `Odin could not run ${tool.name}. The Odin server’s log says what went wrong.`,
            );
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
function clientInput(tool: OdinTool): StandardSchemaWithJSON<Schema.JsonObject> {
  const converted = convertSchemaToJsonSchema(tool.inputSchema);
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

/** What deciding a call reads. */
type PolicyStore = Pick<typeof ThreadStore.Service, 'policyTable'>;

// The descriptions are written for the Agent, whose “you” a client would take for itself.
const instructions =
  'These tools read what the Agent hosted by this Odin server keeps. In their descriptions, “you” and “your” mean that Agent, not the client that calls them, and “the owner” is the person the Agent works for.';

/**
 * Serves `tools` over Streamable HTTP. Each request is answered on its own, so
 * a client keeps no session here.
 */
export function mcpHandler({
  tools,
  store,
  version,
}: {
  readonly tools: ReadonlyArray<OdinTool>;
  readonly store: PolicyStore;
  readonly version: string;
}): (request: Request) => Promise<Response> {
  const registered = tools.map((tool) => ({
    tool,
    inputSchema: clientInput(tool),
  }));
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'odin', version }, { instructions });
    for (const { tool, inputSchema } of registered) {
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema,
        },
        (args, { mcpReq }) =>
          Effect.runPromise(answerCall(tool, JSON.stringify(args), store), {
            signal: mcpReq.signal,
          }),
      );
    }
    return server;
  });
  return (request) => handler.fetch(request);
}
