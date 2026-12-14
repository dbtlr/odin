import { toolDefinition } from '@tanstack/ai';
import { toolSchema } from '@tanstack/ai-effect';
import { Data, Effect, Schema } from 'effect';
import type { ToolClass } from './thread-store/events.ts';

// The tools an Agent can call (docs/glossary.md, Tool class). A tool is
// defined once: a name, a description, an input schema, a Tool class, an
// implementation, and the text of its Approval. Nothing in a definition
// depends on the agent loop, so the same tool can later be served from Odin's
// MCP server (ADR-0001), where a name, a description, a JSON Schema and a call
// that returns JSON are what a tool is.

export type { ToolClass } from './thread-store/events.ts';

/** A tool could not do what it was called for. Its message is the result the model is sent. */
export class ToolError extends Data.TaggedError('ToolError')<{ readonly message: string }> {}

/**
 * What the owner is asked when the Policy asks before a call runs: a request
 * sentence and the labels of the two buttons, written from the call's real
 * arguments. Nothing asks yet; the Policy and Approvals come later.
 */
export interface ApprovalText {
  readonly request: string;
  readonly approve: string;
  readonly deny: string;
}

/** A tool call whose arguments the tool accepted: ready to run, and to ask about. */
export interface PreparedCall {
  readonly run: Effect.Effect<unknown, ToolError>;
  readonly approval: ApprovalText;
}

/** A tool as Odin defines it, with its input type erased so tools of any input share a registry. */
export interface OdinTool {
  readonly name: string;
  readonly description: string;
  readonly toolClass: ToolClass;
  /** The schema of the tool's arguments, offered to the model as JSON Schema. */
  readonly input: Schema.Codec<unknown, unknown>;
  /**
   * Reads a call's arguments, the JSON text the model wrote (empty for none),
   * and prepares the call, or fails with why the arguments do not fit.
   */
  readonly prepare: (argumentsText: string) => Effect.Effect<PreparedCall, ToolError>;
}

/**
 * Defines a tool. `run` returns the tool's result, which must encode as JSON;
 * `approval` writes the text of the tool's Approval from the arguments.
 */
export function defineTool<I, E>(tool: {
  readonly name: string;
  readonly description: string;
  readonly toolClass: ToolClass;
  readonly input: Schema.Codec<I, E>;
  readonly run: (input: I) => Effect.Effect<unknown, ToolError>;
  readonly approval: (input: I) => ApprovalText;
}): OdinTool {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(tool.input));
  return {
    name: tool.name,
    description: tool.description,
    toolClass: tool.toolClass,
    input: tool.input,
    prepare: (argumentsText) =>
      decode(argumentsText.trim() === '' ? '{}' : argumentsText).pipe(
        Effect.mapError(
          (error) =>
            new ToolError({
              message: `The arguments do not fit the input of ${tool.name}: ${error.message}`,
            }),
        ),
        Effect.map((input) => ({ run: tool.run(input), approval: tool.approval(input) })),
      ),
  };
}

/** The tools an Agent can call, by name. */
export interface ToolRegistry {
  readonly tools: ReadonlyArray<OdinTool>;
  readonly get: (name: string) => OdinTool | undefined;
}

// The names the OpenAI-compatible Chat Completions API accepts for a function.
const toolName = /^[A-Za-z0-9_-]{1,64}$/;

/** Collects `tools` into a registry. Two tools with one name, or a name a model cannot call, is a programming error. */
export function toolRegistry(tools: ReadonlyArray<OdinTool>): ToolRegistry {
  const byName = new Map<string, OdinTool>();
  for (const tool of tools) {
    if (!toolName.test(tool.name)) {
      throw new Error(
        `The tool name “${tool.name}” is not valid: use 1 to 64 letters, digits, underscores or hyphens.`,
      );
    }
    if (byName.has(tool.name)) {
      throw new Error(`Two tools are named ${tool.name}.`);
    }
    byName.set(tool.name, tool);
  }
  return { tools, get: (name) => byName.get(name) };
}

/**
 * The registry the server may run while no Policy decides each call: read
 * tools only. A tool of any other class is a programming error until the
 * Policy exists.
 */
export function readToolsOnly(registry: ToolRegistry): ToolRegistry {
  const other = registry.tools.find(({ toolClass }) => toolClass !== 'read');
  if (other !== undefined) {
    throw new Error(
      `Until the Policy decides each tool call, the server registers read tools only, and ${other.name} is ${other.toolClass}.`,
    );
  }
  return registry;
}

/**
 * The registry's tools as TanStack AI tool definitions, with no
 * implementation: the model is offered them, and Odin runs each call itself
 * between model calls (ADR-0011).
 */
export function offeredTools(registry: ToolRegistry) {
  return registry.tools.map((tool) =>
    toolDefinition({
      name: tool.name,
      description: tool.description,
      inputSchema: toolSchema(tool.input),
    }),
  );
}
