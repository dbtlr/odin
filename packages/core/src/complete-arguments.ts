import { Option, Schema } from 'effect';
import { maxApprovalArguments } from './connections/tools.ts';
import { maxApprovalArgumentCharacters } from './tools.ts';
import { hasUnseen } from './visible-text.ts';

// What an Approval's request leaves out of its call (docs/thread-store.md,
// "The complete arguments"). It is worked out from the recorded request and
// the recorded arguments, so an Approval of any age gets the same slip.

/** An argument as `approvalArgument` writes it into a request: isolated, with no terminator inside. */
const argument = '\u2068[^\u2069]*\u2069';
const isolated = /\u2068([^\u2069]*)\u2069/gu;
/** The request of a Connection tool, whose name and tool Odin writes as they are. */
const connectionRequest = /^Let (\S+) run (\S+) with /u;

/** How one of Odin's own tools asks: the arguments that change what a call does, and its question. */
interface OwnRequest {
  readonly names: ReadonlyArray<string>;
  /** Set for a request that never holds one of them, whatever the others read. */
  readonly alwaysLeavesOut?: true;
  /** The part of the request that goes with its arguments, and what the question says there. */
  readonly question?: readonly [part: RegExp, instead: string];
}

const part = (source: string) => new RegExp(source, 'u');
/** Every tool Odin defines, by name. One whose request always shows what its call does names no arguments. */
const ownRequests = new Map<string, OwnRequest>(
  Object.entries({
    create_topic: { names: ['name'], question: [part(`the Topic “${argument}”`), 'this Topic'] },
    move_thread: { names: ['topic'], question: [part(` to ${argument}\\?`), '?'] },
    rename_thread: { names: ['title'], question: [part(` to “${argument}”\\?`), '?'] },
    search_history: { names: ['query'], question: [part(` for “${argument}”`), ''] },
    read_thread: {
      names: ['threadId'],
      question: [part(`the Thread “${argument}”`), 'this Thread'],
    },
    list_threads: { names: ['topic', 'settled'] },
    read_attachment: {
      names: ['id'],
      question: [part(`the Attachment “${argument}”`), 'an Attachment'],
    },
    read_memory: {
      names: ['id'],
      question: [part(`the memory note ${argument}`), 'this memory note'],
    },
    search_memory: { names: ['query'], question: [part(` for ${argument}`), ''] },
    save_memory: {
      names: ['id', 'when', 'text', 'profile'],
      alwaysLeavesOut: true,
      question: [part(`the shared memory note ${argument}`), 'this shared memory note'],
    },
    update_brief: { names: ['text'], question: [part(` with ${argument}`), ''] },
    hindsight_recall: { names: ['query'], question: [part(` for ${argument}`), ''] },
    hindsight_reflect: { names: ['query'], question: [part(` on ${argument}`), ''] },
    hindsight_retain: { names: ['text'], question: [part(argument), 'this'] },
    schedule_history: {
      names: ['scheduleId', 'executionId'],
      question: [part(`the Schedule ${argument}`), 'a Schedule'],
    },
    list_schedules: { names: [] },
    // The slip of a Schedule's proposal shows its own scope.
    create_schedule: { names: [] },
    edit_schedule: { names: [] },
    // The request names the Schedule its id stands for.
    pause_schedule: { names: [] },
    resume_schedule: { names: [] },
    delete_schedule: { names: [] },
    // The request names the brief in Odin's own words, `user` or `memory`.
    read_brief: { names: [] },
    read_memory_profile: { names: [] },
  } satisfies Record<string, OwnRequest>),
);

/** Whether `ownRequests` says how Odin's own tool `toolName` asks. `leftOut` takes a tool without an entry to show everything. */
export const hasRequestEntry = (toolName: string): boolean => ownRequests.has(toolName);

const decodeArguments = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject));

/** Whether a request that shows `segments` shows `text` exactly as it is, every character seen. */
const showsWhole = (segments: ReadonlySet<string>, text: string) =>
  segments.has(text) && !hasUnseen(text, 'name');

/** Whether `value` nests more than `levels` deep. It goes no deeper than that itself. */
const nestsPast = (value: Schema.Json, levels: number): boolean =>
  typeof value === 'object' &&
  value !== null &&
  (levels === 0 || Object.values(value).some((item) => nestsPast(item, levels - 1)));

/**
 * The text a Connection request writes for `value`, or undefined for one whose
 * brackets alone are more than it shows. JSON.stringify overflows the stack on
 * a value nested a few thousand deep.
 */
const requestText = (value: Schema.Json) =>
  typeof value === 'string'
    ? value
    : nestsPast(value, maxApprovalArgumentCharacters / 2)
      ? undefined
      : JSON.stringify(value);

/**
 * The question the slip asks above the complete arguments, when the request
 * leaves some of them out: the request without its arguments. Undefined for a
 * request that shows everything, and for a Schedule's proposal, whose slip
 * shows its own scope.
 */
export function leftOut({
  toolName,
  request,
  argumentsText,
}: {
  readonly toolName: string;
  readonly request: string;
  readonly argumentsText: string;
}): string | undefined {
  const args = Option.getOrUndefined(
    decodeArguments(argumentsText.trim() === '' ? '{}' : argumentsText),
  );
  if (args === undefined) {
    return undefined;
  }
  const segments = new Set([...request.matchAll(isolated)].map((match) => match[1] ?? ''));
  const connection = connectionRequest.exec(request);
  if (connection !== null) {
    const entries = Object.entries(args);
    const whole =
      entries.length <= maxApprovalArguments &&
      entries.every(([name, value]) => {
        const text = requestText(value);
        return showsWhole(segments, name) && text !== undefined && showsWhole(segments, text);
      });
    return whole ? undefined : `Let ${connection[1]} run ${connection[2]}?`;
  }
  const own = ownRequests.get(toolName);
  if (own === undefined) {
    return undefined;
  }
  const holds = (name: string) => {
    const value = args[name];
    if (value === undefined) {
      return true;
    }
    if (toolName === 'move_thread' && typeof value === 'string') {
      // The request names the Topic as it is stored. A call that wrote the name
      // otherwise, by more than case, shows its arguments.
      const named = [...segments].some(
        (shown) => shown.toLowerCase() === value.trim().toLowerCase(),
      );
      return named && !hasUnseen(value.trim(), 'name');
    }
    // An empty brief is what "Clear the user brief?" says.
    return (
      (toolName === 'update_brief' && value === '') ||
      (typeof value === 'string' && showsWhole(segments, value))
    );
  };
  const whole = own.alwaysLeavesOut !== true && own.names.every(holds);
  return whole
    ? undefined
    : own.question === undefined
      ? request
      : request.replace(own.question[0], own.question[1]);
}
