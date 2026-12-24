import type { SchemaInput } from '@tanstack/ai';
import { toolSchema } from '@tanstack/ai-effect';
import { Data, Effect, Option, PubSub, Schema } from 'effect';
import type { CallerRecord } from '../callers/decide.ts';
import { cutTo } from '../history-tools/text.ts';
import { runInProgress } from '../thread-store/decider.ts';
import type { CommandRejected } from '../thread-store/decider.ts';
import type { StoreError, ThreadStore } from '../thread-store/store.ts';
import type { RequestRecord } from './decide.ts';
import { maxRequestCharacters, maxUnfinishedRequests } from './decide.ts';
import { readReplyName, sendRequestName } from './names.ts';

// The tools a Caller sends Requests and reads their replies with
// (docs/configuration.md, "Requests"). They are the Caller's alone: the Agent
// never gets them, and the grant to send permits both, not the Policy.

/** The longest a Caller can wait for a reply, in seconds: Claude Code drops a tool call after 60. */
export const maxWaitSeconds = 45;

/** How many Requests `read_reply` lists when it is given no id. */
const listed = 10;
/** The most characters of a Request's text the list shows. */
const maxListedCharacters = 80;

/** Records a Caller's Request and starts its Run, and answers the Request's id. */
export interface RequestDesk {
  readonly send: (request: {
    readonly keyHash: string;
    readonly text: string;
    readonly continues?: string;
  }) => Effect.Effect<string, CommandRejected | StoreError | RequestsUnavailable>;
}

/** The Agent cannot run now, such as for a missing model key. The message is for the server's log alone. */
export class RequestsUnavailable extends Data.TaggedError('RequestsUnavailable')<{
  readonly message: string;
}> {}

/** What a Caller is told instead of a result. */
export class RequestRefused extends Data.TaggedError('RequestRefused')<{
  readonly message: string;
}> {}

/** The Caller behind a call, with the hash of the key it sent. */
export interface CallingCaller {
  readonly name: string;
  readonly keyHash: string;
}

/** One of the two tools, as the MCP server lists and calls it. */
export interface RequestTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: SchemaInput;
  /** Answers the text the Caller is sent. */
  readonly call: (
    caller: CallingCaller,
    argumentsText: string,
  ) => Effect.Effect<string, RequestRefused | CommandRejected | StoreError | RequestsUnavailable>;
}

type RequestStore = Pick<
  typeof ThreadStore.Service,
  'request' | 'requests' | 'callerByKey' | 'subscribe'
>;

const SendInput = Schema.Struct({
  text: Schema.String.annotate({
    description: `What you want done, with everything the Agent needs to know. Up to ${maxRequestCharacters} characters.`,
  }),
  continues: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'The id of an earlier Request of yours, to follow up in the same conversation. It must have ended.',
    }),
  ),
});

const ReadInput = Schema.Struct({
  request: Schema.optionalKey(
    Schema.String.annotate({
      description: `The id send_request answered. Leave it out to list your ${listed} newest Requests.`,
    }),
  ),
  waitSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: maxWaitSeconds })).annotate({
      description: `How long to wait for a change, from 0 to ${maxWaitSeconds} seconds. ${maxWaitSeconds} when left out.`,
    }),
  ),
});

/** Reads a call's arguments, or refuses them with what does not fit. */
function argumentsOf<I, E>(tool: string, input: Schema.Codec<I, E>) {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(input));
  return (text: string) =>
    Effect.mapError(
      decode(text),
      (error) =>
        new RequestRefused({
          message: `The arguments do not fit the input of ${tool}: ${error.message}`,
        }),
    );
}

/** Where a Request stands, in the words the Caller is told, and what it can do next. */
function standing(request: RequestRecord) {
  const { id, status, reply } = request;
  switch (status) {
    case 'running':
      return {
        request: id,
        state: 'working',
        note: 'The Agent is working on this. Call read_reply with this id to wait for the reply.',
      };
    case 'waiting':
      return {
        request: id,
        state: 'waiting-for-owner',
        note: 'The owner has to decide something first, which can take hours. Go on with other work and call read_reply later.',
      };
    case 'completed':
      return {
        request: id,
        state: 'replied',
        reply: reply ?? '',
        note: 'To follow up, call send_request with this id as continues.',
      };
    case 'failed':
      return {
        request: id,
        state: 'failed',
        note: 'Odin could not finish this. The owner can see why and run it again, and this id then gives the new reply.',
      };
    case 'stopped':
      return {
        request: id,
        state: 'stopped',
        note: 'The owner stopped this. They can run it again, and this id then gives the new reply.',
      };
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/** The tools for Callers over `store`, whose Requests `desk` records and starts. */
export function requestTools(desk: RequestDesk, store: RequestStore): ReadonlyArray<RequestTool> {
  const sendArguments = argumentsOf(sendRequestName, SendInput);
  const readArguments = argumentsOf(readReplyName, ReadInput);

  const find = ({ name }: CallingCaller, id: string) =>
    Effect.flatMap(
      store.request({ caller: name, id }),
      Option.match({
        onNone: () =>
          Effect.fail(
            new RequestRefused({
              message: `You have no Request ${id}. Call read_reply with no request to list yours.`,
            }),
          ),
        onSome: (request) => Effect.succeed(request),
      }),
    );

  /** Refuses a Caller whose key or grant was taken away since its call arrived. */
  const checkGrant = ({ keyHash }: CallingCaller) =>
    Effect.flatMap(store.callerByKey(keyHash), (found: Option.Option<CallerRecord>) =>
      Option.exists(found, ({ tools }) => tools.includes(sendRequestName))
        ? Effect.void
        : Effect.fail(
            new RequestRefused({
              message: 'This key may no longer send Requests or read replies.',
            }),
          ),
    );

  /**
   * Waits until the Request stands elsewhere than it does now, or `seconds`
   * pass. An ended Request does not wait. It watches the store from before it
   * reads the state, so a change in between is not missed.
   */
  const waitForChange = (caller: CallingCaller, id: string, seconds: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const committed = yield* store.subscribe;
        const { threadId, status } = yield* find(caller, id);
        if (seconds === 0 || !runInProgress(status)) {
          return;
        }
        const changed = Effect.gen(function* () {
          for (;;) {
            const { event } = yield* PubSub.take(committed);
            if ('threadId' in event && event.threadId === threadId) {
              const now = yield* find(caller, id);
              if (now.status !== status) {
                return;
              }
            }
          }
        });
        yield* Effect.timeoutOption(changed, `${seconds} seconds`);
      }),
    );

  return [
    {
      name: sendRequestName,
      description: `Ask the Agent hosted by this Odin server to do some work and reply. It answers with what it knows, and it may ask the owner before it changes anything. This returns an id at once and does not wait for the reply: call ${readReplyName} with the id to get it. You can have ${maxUnfinishedRequests} unfinished Requests.`,
      inputSchema: toolSchema(SendInput),
      call: ({ name, keyHash }, argumentsText) =>
        Effect.gen(function* () {
          const input = yield* sendArguments(argumentsText);
          const id = yield* desk.send({ keyHash, ...input });
          console.error(`${name} sent the Request ${id}.`);
          return JSON.stringify(standing(yield* find({ name, keyHash }, id)));
        }),
    },
    {
      name: readReplyName,
      description:
        'Read the reply to a Request you sent. It waits a while for a Request that is still working and answers as soon as that changes, so call it again when the state is still working. With no request it lists your newest Requests and does not wait.',
      inputSchema: toolSchema(ReadInput),
      call: (caller, argumentsText) =>
        Effect.gen(function* () {
          const { request: id, waitSeconds = maxWaitSeconds } = yield* readArguments(argumentsText);
          if (id !== undefined) {
            yield* waitForChange(caller, id, waitSeconds);
          }
          const answer =
            id === undefined
              ? {
                  requests: (yield* store.requests({ caller: caller.name, limit: listed })).map(
                    (request) => ({
                      request: request.id,
                      state: standing(request).state,
                      text: cutTo(request.text, maxListedCharacters),
                    }),
                  ),
                }
              : standing(yield* find(caller, id));
          // Checked after the last read, so a key revoked before it gets nothing.
          yield* checkGrant(caller);
          return JSON.stringify(answer);
        }),
    },
  ];
}
