import { toolDefinition } from '@tanstack/ai';
import type { SchemaInput } from '@tanstack/ai';
import { toolSchema } from '@tanstack/ai-effect';
import { Data, Effect, Predicate, Schema } from 'effect';
import { invisible } from './invisible.ts';
import type { ApprovalText, OwnerChoiceCheck, ToolClass } from './thread-store/events.ts';
import type { StoreError } from './thread-store/store.ts';

// The tools an Agent can call (docs/glossary.md, Tool class). A tool is
// defined once: a name, a description, an input schema, a Tool class, an
// implementation, and the text of its Approval. Keeping the definition
// independent of the agent loop lets other callers use the same tool.

export type { ToolClass } from './thread-store/events.ts';

/** A tool could not do what it was called for. Its message is the result the model is sent. */
export class ToolError extends Data.TaggedError('ToolError')<{ readonly message: string }> {}

/**
 * What the owner is asked when the Policy asks before a call runs: a request
 * sentence and the labels of the two buttons, written from the call's real
 * arguments. The Approval records it (docs/thread-store.md, "Waiting for the
 * owner").
 */
export type { ApprovalText } from './thread-store/events.ts';

/** The most characters of one argument an Approval sentence shows. */
export const maxApprovalArgumentCharacters = 60;

// Characters that end a line or control the terminal: each shows as a space,
// so an argument stays one run of text inside its sentence.
const controls = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
// Double quotation marks of every kind. Inside an argument each becomes the
// single mark ’, so an argument cannot close the quotes of the sentence it
// sits in, which quote with “ and ”.
const doubleQuotes = /["“”„‟«»\uff02〝〞〟⹂❝❞❠\u{1f676}\u{1f677}\u{1f678}]/gu;
/** What an Approval sentence shows for an argument with nothing visible in it. */
const nothingVisible = '(nothing visible)';

/**
 * An argument the model chose, such as a title or a name, prepared for an
 * Approval sentence, so that it cannot reorder or disguise
 * the words around it. Each line break and other control character becomes a
 * space; every character that shows nothing, the direction controls included,
 * is removed; runs of white space become one space, trimmed at both ends; each
 * double quotation mark becomes ’. What is left is cut to `max` code points
 * with an ellipsis, shows as `(nothing visible)` when it is empty, and is
 * wrapped in a first-strong isolate. The call's own arguments are untouched.
 */
export function approvalArgument(text: string, max = maxApprovalArgumentCharacters): string {
  const cleaned = text
    .replaceAll(controls, ' ')
    .replaceAll(invisible, '')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .replaceAll(doubleQuotes, '’');
  const characters = Array.from(cleaned);
  const shown =
    characters.length === 0
      ? nothingVisible
      : characters.length <= max
        ? cleaned
        : `${characters.slice(0, max).join('')}…`;
  return `\u2068${shown}\u2069`;
}

/**
 * A tool's result as text, with whether the tool itself said the result has
 * nothing to report. The text is what the model is sent.
 */
export class ToolOutput extends Data.TaggedClass('ToolOutput')<{
  readonly text: string;
  readonly nothingToReport: boolean;
}> {}

/** Whether a tool's result is a `ToolOutput`. */
export const isToolOutput = (value: unknown): value is ToolOutput =>
  Predicate.isTagged(value, 'ToolOutput');

/**
 * A tool's result as the text its caller is sent: a tool that answers with
 * text, as a Connection's does, as that text, and any other result as its JSON.
 */
export function toolResultText(value: unknown): string {
  if (isToolOutput(value)) {
    return value.text;
  }
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null');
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
  readonly inputSchema: SchemaInput;
  /**
   * The name of the Connection whose server lists the tool, for a tool from a
   * Connection; absent for a tool Odin defines. The server wrote such a tool's
   * description, so the Judge is not sent it.
   */
  readonly connection?: string;
  /**
   * The version the tool enforces when it runs: given the version a call
   * expects, it refuses a mismatch before acting. None for a tool that
   * enforces none, which can never carry an advance approval.
   */
  readonly version?: string;
  /** A name for people, such as “Check disk usage”, that a Connection's server gave the tool. */
  readonly title?: string;
  /**
   * Reads a call's arguments, the JSON text the model wrote (empty for none),
   * and prepares the call, or fails with why the arguments do not fit.
   * `recorded` is what the tool's check read when the call was decided: the
   * call runs against it and its Approval names it. None when the check did
   * not run. `approved` is true for a call the owner approved.
   * `expectedVersion` is the version an advance approval names: a tool that
   * enforces versions refuses to act under any other.
   */
  readonly prepare: (
    argumentsText: string,
    recorded?: OwnerChoiceCheck | null,
    approved?: boolean,
    expectedVersion?: string,
  ) => Effect.Effect<PreparedCall, ToolError>;
  /**
   * The tool's check of the owner's choice, run when the call is
   * decided: what it reads in the store, with `raised` true when the call
   * would change a choice the owner made. Null for a tool with no check,
   * arguments that do not fit, or a check that cannot read what it needs.
   */
  readonly check: (argumentsText: string) => Effect.Effect<OwnerChoiceCheck | null, StoreError>;
}

/**
 * Defines a tool. `run` returns the tool's result, which must encode as JSON;
 * `approval` writes the text of the tool's Approval from the arguments, or
 * from the arguments and what the tool reads to name what it acts on. A tool
 * may carry a `check` of the owner's choice, deterministic code that reads
 * the store when the call is decided and can only raise the call to an ask;
 * `run` and `approval` then receive what it read as `recorded`, and `run`
 * whether the owner approved the call.
 */
export function defineTool<I, E>(tool: {
  readonly name: string;
  readonly description: string;
  readonly toolClass: ToolClass;
  readonly input: Schema.Codec<I, E>;
  readonly run: (
    input: I,
    recorded: OwnerChoiceCheck | null,
    approved: boolean,
  ) => Effect.Effect<unknown, ToolError>;
  readonly approval: (
    input: I,
    recorded: OwnerChoiceCheck | null,
  ) => ApprovalText | Effect.Effect<ApprovalText>;
  readonly check?: (input: I) => Effect.Effect<OwnerChoiceCheck | null, StoreError>;
}): OdinTool {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(tool.input));
  const decodeArguments = (argumentsText: string) =>
    decode(argumentsText.trim() === '' ? '{}' : argumentsText).pipe(
      Effect.mapError(
        (error) =>
          new ToolError({
            message: `The arguments do not fit the input of ${tool.name}: ${error.message}`,
          }),
      ),
    );
  const { check } = tool;
  return {
    name: tool.name,
    description: tool.description,
    toolClass: tool.toolClass,
    inputSchema: toolSchema(tool.input),
    prepare: (argumentsText, recorded = null, approved = false) =>
      Effect.flatMap(decodeArguments(argumentsText), (input) => {
        const approval = tool.approval(input, recorded);
        return Effect.map(
          Effect.isEffect(approval) ? approval : Effect.succeed(approval),
          (text): PreparedCall => ({
            run: tool.run(input, recorded, approved),
            approval: text,
          }),
        );
      }),
    check: (argumentsText) =>
      check === undefined
        ? Effect.succeed(null)
        : decodeArguments(argumentsText).pipe(
            Effect.matchEffect({ onFailure: () => Effect.succeed(null), onSuccess: check }),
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

/** True for a name a model can call: 1 to 64 letters, digits, underscores or hyphens. */
export const isCallableToolName = (name: string): boolean => toolName.test(name);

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
 * The registry's tools as TanStack AI tool definitions, with no
 * implementation: the model is offered them, and Odin runs each call itself
 * between model calls.
 */
export function offeredTools(registry: ToolRegistry) {
  return registry.tools.map((tool) =>
    toolDefinition({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }),
  );
}
