import { Result } from 'effect';
import type { RejectionRule } from '../thread-store/decider.ts';
import type { OdinEvent, PolicyOutcome, PolicyRuleRef, ToolClass } from '../thread-store/events.ts';
import { callerNameProblem } from './name.ts';

// The Thread store's decisions about Callers (docs/thread-store.md,
// "Callers"). Pure, like the rest of the decider.

/** A Caller as the store holds it. Its name is its identity. */
export interface CallerRecord {
  readonly name: string;
  readonly status: 'paired' | 'revoked';
  /** The names of the tools the owner granted it, whether or not Odin serves them now. */
  readonly tools: ReadonlyArray<string>;
  /** The version of the last event that changed its pairing, tools or key. */
  readonly revision: number;
  /** When it was last paired, as an ISO time. */
  readonly pairedAt: string;
  /** When its key was revoked, or null while it is paired. */
  readonly revokedAt: string | null;
  /** When it last made a direct call or sent a Request, or null before its first. */
  readonly lastCalledAt: string | null;
}

/**
 * One direct call of a Caller. One with the decision `allow` and no end was
 * cut off, or Odin could not record its end.
 */
export interface DirectCallRecord {
  readonly id: string;
  readonly caller: string;
  readonly tool: string;
  readonly toolClass: ToolClass;
  /** The arguments as JSON text. */
  readonly arguments: string;
  readonly decision: PolicyOutcome;
  readonly rule: PolicyRuleRef;
  readonly tableId: string;
  readonly raisedForUnreadableRule: boolean;
  readonly decidedAt: string;
  readonly endedAt: string | null;
  readonly outcome: 'returned' | 'failed' | null;
  /** The text the Caller was sent. */
  readonly content: string | null;
  readonly durationMs: number | null;
}

/** The commands about Callers. `served` names the tools Odin serves now. */
export type CallerCommand =
  | {
      readonly _tag: 'PairCaller';
      readonly name: string;
      readonly keyHash: string;
      readonly tools: ReadonlyArray<string>;
      /** The revision of the Caller the owner was shown under this name, or null when none was. */
      readonly replaces: number | null;
      readonly served: ReadonlyArray<string>;
    }
  | {
      readonly _tag: 'SetCallerTools';
      readonly name: string;
      readonly revision: number;
      readonly tools: ReadonlyArray<string>;
      readonly served: ReadonlyArray<string>;
    }
  | { readonly _tag: 'RevokeCallerKey'; readonly name: string }
  | {
      readonly _tag: 'DecideDirectCall';
      readonly callId: string;
      readonly keyHash: string;
      readonly tool: string;
      readonly toolClass: ToolClass;
      readonly arguments: string;
      readonly outcome: PolicyOutcome;
      readonly rule: PolicyRuleRef;
      readonly tableId: string;
      readonly raisedForUnreadableRule: boolean;
    }
  | {
      readonly _tag: 'EndDirectCall';
      readonly name: string;
      readonly callId: string;
      readonly outcome: 'returned' | 'failed';
      readonly content: string;
      readonly durationMs: number;
    };

/** The records a Caller command is decided against. */
export interface CallerState {
  /** The Caller the command names, by its name or by the hash of its current key. */
  readonly caller: CallerRecord | null;
  /** The direct call the command names. */
  readonly call: DirectCallRecord | null;
  /** The id of the Policy table recorded last. */
  readonly policyTable: string | null;
}

interface Rejection {
  readonly rule: RejectionRule;
  readonly message: string;
}
type Decision = Result.Result<ReadonlyArray<OdinEvent>, Rejection>;

const accept = (...events: ReadonlyArray<OdinEvent>): Decision => Result.succeed(events);
const reject = (rule: RejectionRule, message: string): Decision => Result.fail({ rule, message });

/** Refuses a list of tools that is empty or grants one that is neither served nor already granted. */
function toolsRefusal(
  tools: ReadonlyArray<string>,
  served: ReadonlyArray<string>,
  granted: ReadonlyArray<string>,
): Decision | undefined {
  if (tools.length === 0) {
    return reject('InvalidCallerTools', 'Choose at least one tool.');
  }
  const unknown = tools.find((tool) => !served.includes(tool) && !granted.includes(tool));
  return unknown === undefined
    ? undefined
    : reject(
        'InvalidCallerTools',
        `Odin does not serve ${unknown} to Callers now, so it can’t be granted.`,
      );
}

const sameTools = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((tool) => b.includes(tool));

export function decideCaller(
  { caller, call, policyTable }: CallerState,
  command: CallerCommand,
): Decision {
  switch (command._tag) {
    case 'PairCaller': {
      const { name, keyHash, replaces, served } = command;
      const tools = [...new Set(command.tools)];
      const problem = callerNameProblem(name);
      if (problem !== undefined) {
        return reject('InvalidCallerName', problem);
      }
      if (replaces !== (caller?.revision ?? null)) {
        return reject(
          'StaleCaller',
          caller === null
            ? `No Caller is named ${name} any more. Check the request again before you approve it.`
            : replaces === null
              ? `${name} is already a Caller. Check the request again before you replace its key.`
              : `${name} changed after this page showed it. Check the request again before you approve it.`,
        );
      }
      return (
        toolsRefusal(tools, served, caller?.tools ?? []) ??
        accept({ _tag: 'CallerPaired', callerName: name, keyHash, tools })
      );
    }
    case 'SetCallerTools': {
      const tools = [...new Set(command.tools)];
      if (caller === null) {
        return reject('CallerNotFound', `No Caller is named ${command.name}.`);
      }
      if (caller.status === 'revoked') {
        return reject(
          'CallerRevoked',
          'This Caller’s key is revoked. Pair it again to give it tools.',
        );
      }
      if (caller.revision !== command.revision) {
        return reject('StaleCaller', 'This Caller changed. Reopen it and choose its tools again.');
      }
      return (
        toolsRefusal(tools, command.served, caller.tools) ??
        (sameTools(tools, caller.tools)
          ? accept()
          : accept({ _tag: 'CallerToolsChanged', callerName: caller.name, tools }))
      );
    }
    case 'RevokeCallerKey':
      if (caller === null) {
        return reject('CallerNotFound', `No Caller is named ${command.name}.`);
      }
      return caller.status === 'revoked'
        ? accept()
        : accept({ _tag: 'CallerKeyRevoked', callerName: caller.name });
    case 'DecideDirectCall': {
      const { _tag, keyHash: _keyHash, ...decided } = command;
      if (caller === null) {
        return reject('CallerKeyUnknown', 'This key no longer belongs to a paired Caller.');
      }
      if (!caller.tools.includes(command.tool)) {
        return reject('ToolNotGranted', `${caller.name} is no longer granted ${command.tool}.`);
      }
      if (policyTable !== command.tableId) {
        return reject(
          'PolicyTableNotRecorded',
          `Direct call ${command.callId} was decided from a Policy table that is not the last one recorded.`,
        );
      }
      return call === null
        ? accept({ _tag: 'DirectCallDecided', callerName: caller.name, ...decided })
        : reject('DirectCallExists', `A direct call with the id ${command.callId} already exists.`);
    }
    case 'EndDirectCall': {
      const { callId, outcome, content, durationMs } = command;
      if (call === null || call.caller !== command.name) {
        return reject('DirectCallNotFound', `No direct call has the id ${callId}.`);
      }
      if (call.decision !== 'allow') {
        return reject('DirectCallNotAllowed', `The Policy did not allow direct call ${callId}.`);
      }
      return call.endedAt === null
        ? accept({
            _tag: 'DirectCallEnded',
            callerName: call.caller,
            callId,
            outcome,
            content,
            durationMs,
          })
        : reject('DirectCallEnded', `Direct call ${callId} has already ended.`);
    }
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}
