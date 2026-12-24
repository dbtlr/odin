import { Result } from 'effect';
import type { CallerRecord } from '../callers/decide.ts';
import type { RejectionRule, RunStatus } from '../thread-store/decider.ts';
import type { CallerPrincipal, OdinEvent, RunInForce } from '../thread-store/events.ts';
import { sendRequestName } from './names.ts';

// The Thread store's decisions about Requests (docs/thread-store.md,
// "Requests"). Pure, like the rest of the decider.

/** The most characters a Request's text can have. */
export const maxRequestCharacters = 32_000;

/** The most Requests of one Caller that can be unfinished when it sends another. */
export const maxUnfinishedRequests = 3;

/** A Request as its Caller can read it: where its latest Run stands, and the reply once there is one. */
export interface RequestRecord {
  readonly id: string;
  readonly caller: string;
  readonly threadId: string;
  readonly text: string;
  /** The Run of its latest Input. */
  readonly runId: string;
  readonly status: RunStatus;
  /** The text of the last reply of a completed Run, or null before that. */
  readonly reply: string | null;
}

export type RequestCommand =
  | {
      readonly _tag: 'SendRequest';
      readonly requestId: string;
      /** The hash of the key the Caller sent. */
      readonly keyHash: string;
      readonly agentName: string;
      /** The Thread to open, when the Request continues none. */
      readonly threadId: string;
      readonly inputId: string;
      readonly runId: string;
      readonly text: string;
      /** An earlier Request of the same Caller, whose Thread this one joins. */
      readonly continues?: string;
      readonly inForce: RunInForce;
    }
  | {
      readonly _tag: 'RunRequestAgain';
      readonly threadId: string;
      /** The Input the owner was shown, which must be the Thread's latest. */
      readonly inputId: string;
      readonly newInputId: string;
      readonly runId: string;
      readonly inForce: RunInForce;
    };

/** The records a Request command is decided against. */
export interface RequestState {
  /** The Caller whose current key the command names. */
  readonly caller: CallerRecord | null;
  readonly agentExists: boolean;
  /** The ids of the Caller's Requests that are unfinished. */
  readonly unfinished: ReadonlyArray<string>;
  /** The Thread of the Request the command continues, when it is the Caller's. */
  readonly continued: string | null;
  /** The Request's Input to run again, when it is the latest of its Thread. */
  readonly latest: {
    readonly requestId: string;
    readonly caller: string;
    readonly text: string;
    readonly status: RunStatus;
  } | null;
  /** Where the Run in progress of the Thread to join stands, or null when it has none. */
  readonly busy: 'running' | 'waiting' | null;
  /** Whether the Thread to join is settled. */
  readonly settled: boolean;
}

export const emptyRequestState: RequestState = {
  caller: null,
  agentExists: false,
  unfinished: [],
  continued: null,
  latest: null,
  busy: null,
  settled: false,
};

interface Rejection {
  readonly rule: RejectionRule;
  readonly message: string;
}
type Decision = Result.Result<ReadonlyArray<OdinEvent>, Rejection>;

const reject = (rule: RejectionRule, message: string): Decision => Result.fail({ rule, message });

/** A Request's Input and its Run on a Thread, which it returns to the list when it had settled. */
function received({
  threadId,
  inputId,
  runId,
  principal,
  requestId,
  text,
  inForce,
  settled,
}: {
  readonly threadId: string;
  readonly inputId: string;
  readonly runId: string;
  readonly principal: CallerPrincipal;
  readonly requestId: string;
  readonly text: string;
  readonly inForce: RunInForce;
  readonly settled: boolean;
}): ReadonlyArray<OdinEvent> {
  return [
    {
      _tag: 'InputReceived',
      threadId,
      inputId,
      principal,
      input: { kind: 'request', requestId, text, attachments: [] },
    },
    ...(settled ? [{ _tag: 'ThreadReturned', threadId } as const] : []),
    { _tag: 'RunStarted', threadId, runId, inputId, inForce },
  ];
}

/** Decides a command about a Request against the records it names. */
export function decideRequest(state: RequestState, command: RequestCommand): Decision {
  const { settled } = state;
  if (command._tag === 'RunRequestAgain') {
    const { threadId, newInputId, runId, inForce } = command;
    const { latest } = state;
    if (latest === null || state.busy !== null || latest.status === 'completed') {
      return reject(
        'RequestNotAgain',
        'This Request can’t run again: something newer is in its Thread, or it already has a reply. Reopen the Thread to see where it stands.',
      );
    }
    return Result.succeed(
      received({
        threadId,
        inputId: newInputId,
        runId,
        principal: { kind: 'caller', name: latest.caller },
        requestId: latest.requestId,
        text: latest.text,
        inForce,
        settled,
      }),
    );
  }
  const { caller, unfinished } = state;
  const { requestId, text, continues, agentName, inputId, runId, inForce } = command;
  if (caller === null) {
    return reject('CallerKeyUnknown', 'This key no longer belongs to a paired Caller.');
  }
  if (!caller.tools.includes(sendRequestName)) {
    return reject('ToolNotGranted', `${caller.name} is not granted Requests.`);
  }
  if (!state.agentExists) {
    return reject('AgentNotFound', `No Agent is named ${agentName}.`);
  }
  const length = Array.from(text).length;
  if (text.trim() === '' || length > maxRequestCharacters) {
    return reject(
      'InvalidRequest',
      `A Request needs text of up to ${maxRequestCharacters.toLocaleString('en-US')} characters. This one has ${length.toLocaleString('en-US')}.`,
    );
  }
  if (unfinished.length >= maxUnfinishedRequests) {
    return reject(
      'TooManyRequests',
      `${unfinished.length} of your Requests are unfinished: ${unfinished.join(', ')}. Read their replies with read_reply, and send this one once one of them has ended.`,
    );
  }
  if (continues !== undefined && state.continued === null) {
    return reject('RequestNotFound', `You have no Request ${continues} to continue.`);
  }
  if (state.busy !== null) {
    return reject(
      'ThreadBusy',
      state.busy === 'waiting'
        ? `The Thread of Request ${continues} waits for the owner. Send this once that is decided, or send it without continues.`
        : `The Thread of Request ${continues} is still working. Send this once that has ended, or send it without continues.`,
    );
  }
  const threadId = state.continued ?? command.threadId;
  return Result.succeed([
    ...(state.continued === null ? [{ _tag: 'ThreadOpened', threadId, agentName } as const] : []),
    ...received({
      threadId,
      inputId,
      runId,
      principal: { kind: 'caller', name: caller.name },
      requestId,
      text,
      inForce,
      settled,
    }),
  ]);
}
