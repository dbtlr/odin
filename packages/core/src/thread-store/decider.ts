import { Data, Result } from 'effect';
import type { AgentSection, InputContent, OdinEvent, Principal } from './events.ts';

// The decider turns a command and the state it needs into events, or a
// rejection. It does no I/O and reads no clock: the store loads the state from
// the projections first and adds the envelope to the events afterwards.

/** An Agent as the store holds it, keyed by its name at setup. */
export interface AgentRecord {
  readonly name: string;
  readonly instructions: string;
  readonly model: {
    readonly provider: 'openai-compatible';
    readonly baseURL: string;
    readonly model: string;
    readonly apiKeyEnv: string;
  };
}

export interface ThreadRecord {
  readonly id: string;
  readonly agentName: string;
}

export interface InputRecord {
  readonly id: string;
  readonly threadId: string;
  /** The Run this Input started, once it has started one. */
  readonly runId: string | undefined;
}

export type RunStatus = 'running' | 'completed' | 'stopped' | 'failed';

export interface RunRecord {
  readonly id: string;
  readonly threadId: string;
  readonly inputId: string;
  readonly status: RunStatus;
}

/**
 * The records a command is decided against. The store loads the ones the
 * command names; for Start Run, `runs` also holds the Thread's running Run, and
 * for Recover Run, every Run of the recovered Run's Input and any Run that
 * already has the retry's id.
 */
export interface DecisionState {
  readonly sections: ReadonlyArray<{
    readonly agentId: string;
    readonly section: string;
    readonly revision: string;
  }>;
  readonly agents: ReadonlyMap<string, AgentRecord>;
  readonly threads: ReadonlyMap<string, ThreadRecord>;
  readonly inputs: ReadonlyMap<string, InputRecord>;
  readonly runs: ReadonlyMap<string, RunRecord>;
}

export const emptyDecisionState: DecisionState = {
  sections: [],
  agents: new Map(),
  threads: new Map(),
  inputs: new Map(),
  runs: new Map(),
};

export type Command =
  | {
      readonly _tag: 'SaveAgentSection';
      readonly agentId: string;
      readonly section: AgentSection;
      readonly revision: string | null;
    }
  | { readonly _tag: 'ConfigureAgent'; readonly agent: AgentRecord }
  | { readonly _tag: 'OpenThread'; readonly threadId: string; readonly agentName: string }
  | {
      readonly _tag: 'ReceiveInput';
      readonly threadId: string;
      readonly inputId: string;
      readonly principal: Principal;
      readonly input: InputContent;
    }
  | {
      readonly _tag: 'StartRun';
      readonly threadId: string;
      readonly runId: string;
      readonly inputId: string;
    }
  | {
      readonly _tag: 'RecordAssistantMessage';
      readonly runId: string;
      readonly messageId: string;
      readonly text: string;
    }
  | { readonly _tag: 'CompleteRun'; readonly runId: string }
  | { readonly _tag: 'StopRun'; readonly runId: string; readonly principal: Principal }
  | { readonly _tag: 'FailRun'; readonly runId: string; readonly reason: string }
  | { readonly _tag: 'RecoverRun'; readonly runId: string; readonly retryRunId: string };

/** Why Recover Run fails a Run that it retries (docs/thread-store.md, Recovery at boot). */
export const serverStoppedReason = 'The Odin server stopped before the Run was settled.';

/** Why Recover Run fails a retry, which it does not retry again. */
export const retryStoppedReason =
  'The Odin server stopped before the Run was settled. The Run was already a retry of its Input, so it is not retried again.';

/** The rule a rejected command broke. */
export type RejectionRule =
  | 'StaleSection'
  | 'AgentNotFound'
  | 'ThreadOpenForAnotherAgent'
  | 'ThreadNotFound'
  | 'InputExists'
  | 'InputNotFound'
  | 'InputInAnotherThread'
  | 'InputAlreadyStartedRun'
  | 'RunExists'
  | 'ThreadBusy'
  | 'RunNotFound'
  | 'RunEnded';

/** A command the store refused. `message` says which rule it broke. */
export class CommandRejected extends Data.TaggedError('CommandRejected')<{
  readonly rule: RejectionRule;
  readonly message: string;
}> {}

export function staleSection() {
  return new CommandRejected({
    rule: 'StaleSection',
    message:
      'This section changed on another device. Copy any edits you need, then choose Discard to load the latest settings.',
  });
}

export type Decision = Result.Result<ReadonlyArray<OdinEvent>, CommandRejected>;

const accept = (...events: ReadonlyArray<OdinEvent>): Decision => Result.succeed(events);
const reject = (rule: RejectionRule, message: string): Decision =>
  Result.fail(new CommandRejected({ rule, message }));

/** Decides a command against the records it names. */
export function decide(state: DecisionState, command: Command): Decision {
  switch (command._tag) {
    case 'SaveAgentSection': {
      const { agentId, section, revision } = command;
      if (!state.agents.has(agentId) || state.sections.some((row) => row.agentId !== agentId)) {
        return reject('AgentNotFound', 'This Agent does not own the settings.');
      }
      const current = state.sections.find((row) => row.section === section.kind);
      if ((current?.revision ?? null) !== revision) {
        return Result.fail(staleSection());
      }
      return accept({ _tag: 'AgentSectionSaved', agentId, section });
    }
    case 'ConfigureAgent': {
      // This event records the resolved model and instructions for Runs.
      const { name, instructions, model } = command.agent;
      const stored = state.agents.get(name);
      return stored !== undefined && sameAgent(stored, command.agent)
        ? accept()
        : accept({ _tag: 'AgentConfigured', name, instructions, model });
    }
    case 'OpenThread': {
      if (!state.agents.has(command.agentName)) {
        return reject('AgentNotFound', `No Agent is named ${command.agentName}.`);
      }
      const thread = state.threads.get(command.threadId);
      if (thread === undefined) {
        return accept({
          _tag: 'ThreadOpened',
          threadId: command.threadId,
          agentName: command.agentName,
        });
      }
      return thread.agentName === command.agentName
        ? accept()
        : reject(
            'ThreadOpenForAnotherAgent',
            `Thread ${command.threadId} belongs to the Agent ${thread.agentName}.`,
          );
    }
    case 'ReceiveInput': {
      if (!state.threads.has(command.threadId)) {
        return reject('ThreadNotFound', `No Thread has the id ${command.threadId}.`);
      }
      if (state.inputs.has(command.inputId)) {
        return reject('InputExists', `An Input with the id ${command.inputId} already exists.`);
      }
      return accept({
        _tag: 'InputReceived',
        threadId: command.threadId,
        inputId: command.inputId,
        principal: command.principal,
        input: command.input,
      });
    }
    case 'StartRun': {
      if (!state.threads.has(command.threadId)) {
        return reject('ThreadNotFound', `No Thread has the id ${command.threadId}.`);
      }
      const input = state.inputs.get(command.inputId);
      if (input === undefined) {
        return reject('InputNotFound', `No Input has the id ${command.inputId}.`);
      }
      if (input.threadId !== command.threadId) {
        return reject(
          'InputInAnotherThread',
          `Input ${command.inputId} belongs to Thread ${input.threadId}.`,
        );
      }
      if (input.runId !== undefined) {
        return reject(
          'InputAlreadyStartedRun',
          `Input ${command.inputId} already started Run ${input.runId}.`,
        );
      }
      if (state.runs.has(command.runId)) {
        return reject('RunExists', `A Run with the id ${command.runId} already exists.`);
      }
      const busy = [...state.runs.values()].find(
        (run) => run.threadId === command.threadId && run.status === 'running',
      );
      if (busy !== undefined) {
        return reject(
          'ThreadBusy',
          `Thread ${command.threadId} already has Run ${busy.id} running. Wait for it to end before sending another message.`,
        );
      }
      return accept({
        _tag: 'RunStarted',
        threadId: command.threadId,
        runId: command.runId,
        inputId: command.inputId,
      });
    }
    case 'RecordAssistantMessage':
    case 'CompleteRun':
    case 'StopRun':
    case 'FailRun': {
      const run = state.runs.get(command.runId);
      if (run === undefined) {
        return reject('RunNotFound', `No Run has the id ${command.runId}.`);
      }
      if (run.status !== 'running') {
        return reject('RunEnded', `Run ${command.runId} has already ${run.status}.`);
      }
      return accept(runEvent(run, command));
    }
    case 'RecoverRun': {
      const run = state.runs.get(command.runId);
      if (run === undefined) {
        return reject('RunNotFound', `No Run has the id ${command.runId}.`);
      }
      if (run.status !== 'running') {
        return reject('RunEnded', `Run ${command.runId} has already ${run.status}.`);
      }
      if (state.runs.has(command.retryRunId)) {
        return reject('RunExists', `A Run with the id ${command.retryRunId} already exists.`);
      }
      const { threadId, inputId } = run;
      const wasRetry = [...state.runs.values()].some(
        (other) => other.inputId === inputId && other.id !== run.id,
      );
      if (wasRetry) {
        return accept({ _tag: 'RunFailed', threadId, runId: run.id, reason: retryStoppedReason });
      }
      return accept(
        { _tag: 'RunFailed', threadId, runId: run.id, reason: serverStoppedReason },
        { _tag: 'RunStarted', threadId, runId: command.retryRunId, inputId },
      );
    }
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

/** The event for a command on a running Run, on the Run's own Thread. */
function runEvent(
  run: RunRecord,
  command: Extract<
    Command,
    { _tag: 'RecordAssistantMessage' | 'CompleteRun' | 'StopRun' | 'FailRun' }
  >,
): OdinEvent {
  const { threadId } = run;
  switch (command._tag) {
    case 'RecordAssistantMessage':
      return {
        _tag: 'AssistantMessageRecorded',
        threadId,
        runId: run.id,
        messageId: command.messageId,
        text: command.text,
      };
    case 'CompleteRun':
      return { _tag: 'RunCompleted', threadId, runId: run.id };
    case 'StopRun':
      return { _tag: 'RunStopped', threadId, runId: run.id, principal: command.principal };
    case 'FailRun':
      return { _tag: 'RunFailed', threadId, runId: run.id, reason: command.reason };
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

function sameAgent(stored: AgentRecord, configured: AgentRecord): boolean {
  return (
    stored.instructions === configured.instructions &&
    stored.model.provider === configured.model.provider &&
    stored.model.baseURL === configured.model.baseURL &&
    stored.model.model === configured.model.model &&
    stored.model.apiKeyEnv === configured.model.apiKeyEnv
  );
}
