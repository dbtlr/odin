import type { SchemaInput } from '@tanstack/ai';
import { Effect, Schema } from 'effect';
import { ToolError, ToolOutput, approvalArgument } from '../tools.ts';
import type { ApprovalText, OdinTool, ToolClass } from '../tools.ts';
import { inputCheck } from './input-schema.ts';
import type { InputCheck } from './input-schema.ts';

// A Connection's tools as Odin defines them (docs/configuration.md, "The tools
// the Agent sees"). The server lists each tool's name, description and input
// schema; everything else is Odin's: the full name, the Tool class, which comes
// from configuration and never from the server, the Approval, and what the
// model is sent of the result.

/** A tool as its server lists it. `annotations` are the server's own hints, which Odin ignores. */
export interface ListedTool {
  readonly name: string;
  readonly description: string;
  /** The server's JSON Schema for the arguments; none for a tool that lists none. */
  readonly inputSchema: SchemaInput | undefined;
  readonly annotations?: unknown;
  /** The version the tool says it enforces, from its `_meta` key `odin/version`. */
  readonly version?: string;
  /** The server's name for the tool for people, from its `title`; shown beside the full name only. */
  readonly title?: string;
}

/** The `_meta` keys a Connection tool uses to speak to Odin (docs/configuration.md, "Versions and reports"). */
export const connectionMeta = {
  /** A listed tool's version, which it enforces when it runs. */
  version: 'odin/version',
  /** On a call, the version the tool must enforce before it acts. */
  expectedVersion: 'odin/expected-version',
  /** On a result, `nothing` when the result has nothing to report. */
  report: 'odin/report',
} as const;

/** One part of a tool result, as MCP returns it. */
export type ConnectionContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image' | 'audio'; readonly data: string; readonly mimeType: string }
  | { readonly type: 'resource'; readonly resource: { readonly uri: string } }
  | { readonly type: 'resource_link'; readonly uri: string; readonly name?: string };

/** A tool result, as MCP returns it. */
export interface ConnectionCallResult {
  readonly content?: ReadonlyArray<ConnectionContent>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  /** The result's `odin/report` indication, when it has one that is text. */
  readonly report?: string;
}

/** A call's arguments: the JSON object the model wrote. */
export type ConnectionArguments = Schema.JsonObject;

/**
 * Calls the server's tool `name`; `signal` aborts the call. `expectedVersion`
 * goes in the request's `_meta` as the version the tool must enforce.
 */
export type ConnectionCall = (
  name: string,
  args: ConnectionArguments,
  signal: AbortSignal,
  expectedVersion?: string,
) => Promise<ConnectionCallResult>;

/** The most arguments a Connection tool's Approval names. */
export const maxApprovalArguments = 6;
/** The most characters of a result the model is sent. */
export const maxResultCharacters = 100_000;

/** The sentence and buttons of a Connection tool's Approval, written from the call's arguments. */
function approvalOf(connection: string, tool: string, args: ConnectionArguments): ApprovalText {
  const entries = Object.entries(args);
  const shown = entries
    .slice(0, maxApprovalArguments)
    .map(
      ([name, value]) =>
        `${approvalArgument(name)} “${approvalArgument(typeof value === 'string' ? value : JSON.stringify(value))}”`,
    );
  const rest = entries.length - shown.length;
  if (rest > 0) {
    shown.push(`and ${rest} more ${rest === 1 ? 'argument' : 'arguments'}`);
  }
  return {
    request: `Let ${connection} run ${tool} with ${shown.length === 0 ? 'no arguments' : shown.join(', ')}?`,
    approve: 'Run it',
    deny: 'Don’t run it',
  };
}

/** A part that is not text, named in place of its contents. */
function nameOf(part: ConnectionContent): string {
  switch (part.type) {
    case 'text':
      return part.text;
    case 'image':
    case 'audio':
      return `[${part.type}: ${part.mimeType}]`;
    case 'resource':
      return `[resource: ${part.resource.uri}]`;
    case 'resource_link':
      return `[resource link: ${part.uri}]`;
  }
}

/**
 * What the model is sent of a result: its parts in order, text as it is and
 * every other part by its name, joined by blank lines. A result with no text
 * part and structured content leads with that content's JSON. Cut at
 * `maxResultCharacters`, with a line that says how much was left out.
 */
export function resultText(result: ConnectionCallResult): string {
  const content = result.content ?? [];
  const parts = content.map(nameOf);
  if (!content.some(({ type }) => type === 'text') && result.structuredContent !== undefined) {
    parts.unshift(JSON.stringify(result.structuredContent));
  }
  const text = parts.join('\n\n');
  if (text.length <= maxResultCharacters) {
    return text;
  }
  const characters = Array.from(text);
  return characters.length <= maxResultCharacters
    ? text
    : `${characters.slice(0, maxResultCharacters).join('')}\n\n[${characters.length - maxResultCharacters} more characters were cut from this result.]`;
}

const decodeArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject));

/** A call's arguments, the JSON object the model wrote (empty for none). */
function argumentsOf(
  name: string,
  argumentsText: string,
): Effect.Effect<ConnectionArguments, ToolError> {
  return decodeArguments(argumentsText.trim() === '' ? '{}' : argumentsText).pipe(
    Effect.mapError(
      () => new ToolError({ message: `The arguments of ${name} must be a JSON object.` }),
    ),
  );
}

/**
 * The tool `listed` of the Connection `connection`, as the Agent sees it:
 * named `<connection>_<tool>`, with the Tool class `tools` gives it or else
 * consequential, an Approval Odin writes, and a call through `call` that the
 * result reaches the model from as text.
 */
export function connectionTool({
  connection,
  listed,
  tools,
  call,
  check = inputCheck(),
}: {
  readonly connection: string;
  readonly listed: ListedTool;
  readonly tools: Readonly<Record<string, ToolClass>>;
  readonly call: ConnectionCall;
  /** Shared by a pool's tools, so each schema compiles once and warns once. */
  readonly check?: InputCheck;
}): OdinTool {
  const name = `${connection}_${listed.name}`;
  const toolClass: ToolClass = Object.hasOwn(tools, listed.name)
    ? (tools[listed.name] ?? 'consequential')
    : 'consequential';
  const { inputSchema } = listed;
  // The call's arguments as the model wrote them, once they fit the listed schema.
  const checkedArguments = (argumentsText: string) =>
    Effect.flatMap(argumentsOf(name, argumentsText), (args) => {
      const problem =
        inputSchema === undefined
          ? undefined
          : check({ connection, tool: listed.name, inputSchema }, args);
      return problem === undefined
        ? Effect.succeed(args)
        : Effect.fail(
            new ToolError({
              message: `The arguments of ${name} do not fit its input schema: ${problem}`,
            }),
          );
    });
  return {
    name,
    description: listed.description,
    toolClass,
    inputSchema: listed.inputSchema ?? { type: 'object', properties: {} },
    connection,
    ...(listed.version !== undefined && { version: listed.version }),
    ...(listed.title !== undefined && { title: listed.title }),
    prepare: (argumentsText, _recorded, _approved, expectedVersion) =>
      Effect.map(checkedArguments(argumentsText), (args) => ({
        approval: approvalOf(connection, listed.name, args),
        run: Effect.tryPromise({
          try: (signal) => call(listed.name, args, signal, expectedVersion),
          catch: (cause) =>
            new ToolError({
              message: `The Connection ${connection} could not run ${listed.name}: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        }).pipe(
          Effect.flatMap((result) =>
            result.isError === true
              ? Effect.fail(new ToolError({ message: resultText(result) }))
              : Effect.succeed(
                  new ToolOutput({
                    text: resultText(result),
                    nothingToReport: result.report === 'nothing',
                  }),
                ),
          ),
        ),
      })),
    check: () => Effect.succeed(null),
  };
}
