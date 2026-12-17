import { Result } from 'effect';
import type { OdinEvent } from '../thread-store/events.ts';
import type { RejectionRule } from '../thread-store/decider.ts';
import { approvalCovers, canonicalJson } from './model.ts';
import type {
  AdvanceApproval,
  ExecutionOutcome,
  ExecutionScope,
  ScheduleDefinition,
  ScheduleReport,
} from './model.ts';
import { ruleProblem } from './rules.ts';

// The Thread store's decisions about Schedules (ADR-0012). Pure, like the
// rest of the decider: the store loads the records and supplies the times.

/** Where a Schedule stands: firing, paused, or deleted for good. */
export type ScheduleStatus = 'active' | 'paused' | 'deleted';

/** A Schedule as the store holds it. */
export interface ScheduleRecord {
  /** The stable identity the Schedule acts under, which never changes. */
  readonly id: string;
  readonly agentName: string;
  readonly definition: ScheduleDefinition;
  readonly status: ScheduleStatus;
  /** The ISO time of the last firing claimed or skipped, or when the rule started counting. */
  readonly cursor: string;
  readonly approval: AdvanceApproval | null;
  /** The id of the Schedule's last event, for an edit that names what it changes. */
  readonly revision: string;
  readonly createdAt: string;
  /** Executions that are running or waiting for the owner: not yet ended. */
  readonly activeExecutions: number;
}

/** One execution of a Schedule, from its firing to the delivery of its report. */
export interface ExecutionRecord {
  readonly id: string;
  readonly scheduleId: string;
  readonly dueAt: string;
  readonly startedAt: string;
  readonly catchUp: boolean;
  /** The Thread its report goes to, captured when it started. */
  readonly destination: string;
  readonly snapshot: number | null;
  readonly scope: ExecutionScope;
  readonly endedAt: string | null;
  readonly outcome: ExecutionOutcome | null;
  readonly report: ScheduleReport | null;
  readonly deliveredAt: string | null;
}

/** The commands about Schedules. Times are ISO times the caller read from its clock. */
export type ScheduleCommand =
  | {
      readonly _tag: 'CreateSchedule';
      readonly scheduleId: string;
      readonly agentName: string;
      readonly definition: ScheduleDefinition;
      readonly active: boolean;
      readonly at: string;
    }
  | {
      readonly _tag: 'EditSchedule';
      readonly scheduleId: string;
      readonly definition: ScheduleDefinition;
      readonly at: string;
      /** The revision the editor read. Any revision when omitted. */
      readonly revision?: string | undefined;
    }
  | { readonly _tag: 'PauseSchedule'; readonly scheduleId: string }
  | { readonly _tag: 'ResumeSchedule'; readonly scheduleId: string; readonly at: string }
  | { readonly _tag: 'DeleteSchedule'; readonly scheduleId: string }
  | {
      readonly _tag: 'GrantAdvanceApproval';
      readonly scheduleId: string;
      readonly approval: AdvanceApproval;
    }
  | { readonly _tag: 'RevokeAdvanceApproval'; readonly scheduleId: string }
  | {
      readonly _tag: 'SkipFirings';
      readonly revision: string;
      readonly scheduleId: string;
      readonly dueAts: ReadonlyArray<string>;
    }
  | {
      readonly _tag: 'StartExecution';
      readonly revision: string;
      readonly scheduleId: string;
      readonly executionId: string;
      readonly dueAt: string;
      /** Earlier missed firings this claim skips, in order. */
      readonly skipped: ReadonlyArray<string>;
      readonly catchUp: boolean;
    }
  | {
      readonly _tag: 'EndExecution';
      readonly executionId: string;
      readonly outcome: ExecutionOutcome;
      readonly report: ScheduleReport | null;
    }
  | { readonly _tag: 'DeliverReport'; readonly executionId: string };

/** The records a Schedule command is decided against. */
export interface ScheduleState {
  readonly schedules: ReadonlyMap<string, ScheduleRecord>;
  readonly executions: ReadonlyMap<string, ExecutionRecord>;
  /** The Threads a command names, with their Agent. */
  readonly threads: ReadonlyMap<string, { readonly agentName: string }>;
  readonly agents: ReadonlySet<string>;
  /** For Start Execution, the sequence of the destination's last message, if it has one. */
  readonly destinationThrough: number | null;
  /** For Deliver Report, whether the destination has a Run that is running or waiting. */
  readonly destinationBusy: boolean;
  /** For Deliver Report, whether the destination is settled. */
  readonly destinationSettled: boolean;
  /** For End Execution, whether its private Run is still running or waiting. */
  readonly executionRunInProgress: boolean;
}

interface Rejection {
  readonly rule: RejectionRule;
  readonly message: string;
}

type Decision = Result.Result<ReadonlyArray<OdinEvent>, Rejection>;

const accept = (...events: ReadonlyArray<OdinEvent>): Decision => Result.succeed(events);
const reject = (rule: RejectionRule, message: string): Decision => Result.fail({ rule, message });

/** The most executions a Schedule may have running or waiting at once. */
export const maxActiveLimit = 20;

/** Why `definition` cannot be saved for an Agent's Schedule, or null when it can. */
export function definitionProblem(
  definition: ScheduleDefinition,
  agentName: string,
  threads: ScheduleState['threads'],
): string | null {
  const name = definition.name.trim();
  if (name === '' || Array.from(name).length > 80 || /[\r\n]/.test(name)) {
    return 'A Schedule needs a name of one line, at most 80 characters.';
  }
  const rule = ruleProblem(definition.rule);
  if (rule !== null) {
    return rule;
  }
  if (
    !Number.isInteger(definition.maxActive) ||
    definition.maxActive < 1 ||
    definition.maxActive > maxActiveLimit
  ) {
    return `A Schedule runs from 1 to ${maxActiveLimit} executions at once.`;
  }
  if (definition.work.kind === 'agent' && definition.instructions.trim() === '') {
    return 'A Schedule that starts the Agent needs instructions.';
  }
  if (definition.work.kind === 'action' && definition.work.action.tool.trim() === '') {
    return 'A fixed action names its tool.';
  }
  if (definition.access.tools.some((tool) => tool.trim() === '')) {
    return 'A granted tool is named by its full name.';
  }
  if (threads.get(definition.destination)?.agentName !== agentName) {
    return `Thread ${definition.destination} is not one of this Agent's Threads.`;
  }
  return null;
}

function scheduleOf(state: ScheduleState, scheduleId: string) {
  const schedule = state.schedules.get(scheduleId);
  return schedule === undefined || schedule.status === 'deleted' ? undefined : schedule;
}

const notFound = (scheduleId: string) =>
  reject('ScheduleNotFound', `No Schedule has the id ${scheduleId}.`);

/** Decides one command about a Schedule. */
export function decideSchedule(state: ScheduleState, command: ScheduleCommand): Decision {
  // The Input and fixed call were prepared from the definition we read.
  // If an edit won the race, plan again against its timing and permissions.
  if (command._tag === 'StartExecution' || command._tag === 'SkipFirings') {
    const planned = scheduleOf(state, command.scheduleId);
    if (planned && planned.revision !== command.revision) {
      return reject('StaleSchedule', 'The Schedule changed while its firing was being planned.');
    }
  }
  switch (command._tag) {
    case 'CreateSchedule': {
      const { scheduleId, agentName, definition } = command;
      if (!state.agents.has(agentName)) {
        return reject('AgentNotFound', `No Agent is named ${agentName}.`);
      }
      // A deleted Schedule keeps its id, so its identity is never reused.
      if (state.schedules.has(scheduleId) || scheduleId.trim() === '') {
        return reject('ScheduleExists', `A Schedule with the id ${scheduleId} already exists.`);
      }
      const problem = definitionProblem(definition, agentName, state.threads);
      return problem !== null
        ? reject('InvalidSchedule', problem)
        : accept({
            _tag: 'ScheduleCreated',
            scheduleId,
            agentName,
            definition,
            active: command.active,
            from: command.at,
          });
    }
    case 'EditSchedule': {
      const schedule = scheduleOf(state, command.scheduleId);
      if (schedule === undefined) {
        return notFound(command.scheduleId);
      }
      if (command.revision !== undefined && command.revision !== schedule.revision) {
        return reject('StaleSchedule', 'This Schedule changed. Reopen it and edit it again.');
      }
      const before = schedule.definition;
      const moved = command.definition.destination !== before.destination;
      // A move turns history off: reading the new destination needs a fresh opt-in.
      const definition = moved
        ? { ...command.definition, access: { ...command.definition.access, history: false } }
        : command.definition;
      const problem = definitionProblem(definition, schedule.agentName, state.threads);
      if (problem !== null) {
        return reject('InvalidSchedule', problem);
      }
      if (canonicalJson(definition) === canonicalJson(before)) {
        return accept();
      }
      const ruleChanged = canonicalJson(definition.rule) !== canonicalJson(before.rule);
      const { approval } = schedule;
      const keepsApproval =
        approval === null ||
        (definition.work.kind === 'action' && approvalCovers(approval, definition.work.action));
      return accept(
        {
          _tag: 'ScheduleEdited',
          scheduleId: schedule.id,
          definition,
          // A firing can commit after the editor reads the clock but before this edit.
          from: ruleChanged && command.at > schedule.cursor ? command.at : null,
        },
        ...(keepsApproval
          ? []
          : [{ _tag: 'AdvanceApprovalRevoked', scheduleId: schedule.id } as const]),
      );
    }
    case 'PauseSchedule':
    case 'ResumeSchedule': {
      const schedule = scheduleOf(state, command.scheduleId);
      if (schedule === undefined) {
        return notFound(command.scheduleId);
      }
      if (command._tag === 'PauseSchedule') {
        return schedule.status === 'paused'
          ? accept()
          : accept({ _tag: 'SchedulePaused', scheduleId: schedule.id });
      }
      return schedule.status === 'active'
        ? accept()
        : accept({ _tag: 'ScheduleResumed', scheduleId: schedule.id, from: command.at });
    }
    case 'DeleteSchedule': {
      const schedule = scheduleOf(state, command.scheduleId);
      if (schedule === undefined) {
        return notFound(command.scheduleId);
      }
      // Deletion removes the run page where the owner answers or stops work.
      if (schedule.activeExecutions > 0) {
        return reject(
          'ScheduleBusy',
          'A run is still active. Finish or stop active runs before deleting this Schedule.',
        );
      }
      return accept({ _tag: 'ScheduleDeleted', scheduleId: schedule.id });
    }
    case 'GrantAdvanceApproval': {
      const schedule = scheduleOf(state, command.scheduleId);
      if (schedule === undefined) {
        return notFound(command.scheduleId);
      }
      const { work } = schedule.definition;
      if (work.kind !== 'action' || !approvalCovers(command.approval, work.action)) {
        return reject(
          'ApprovalScope',
          'An advance approval covers the exact fixed action of its Schedule: the same tool and the same complete arguments.',
        );
      }
      if (command.approval.version.trim() === '') {
        return reject(
          'ApprovalScope',
          'An advance approval needs the version the tool enforces when it runs.',
        );
      }
      return accept({
        _tag: 'AdvanceApprovalGranted',
        scheduleId: schedule.id,
        approval: command.approval,
      });
    }
    case 'RevokeAdvanceApproval': {
      const schedule = scheduleOf(state, command.scheduleId);
      if (schedule === undefined) {
        return notFound(command.scheduleId);
      }
      return schedule.approval === null
        ? accept()
        : accept({ _tag: 'AdvanceApprovalRevoked', scheduleId: schedule.id });
    }
    case 'SkipFirings': {
      const schedule = scheduleOf(state, command.scheduleId);
      if (schedule === undefined) {
        return notFound(command.scheduleId);
      }
      if (!command.dueAts.every((dueAt) => dueAt > schedule.cursor)) {
        return reject('FiringClaimed', 'A firing this skips was already claimed or skipped.');
      }
      return command.dueAts.length === 0
        ? accept()
        : accept({ _tag: 'FiringsSkipped', scheduleId: schedule.id, dueAts: command.dueAts });
    }
    case 'StartExecution': {
      const schedule = scheduleOf(state, command.scheduleId);
      if (schedule === undefined) {
        return notFound(command.scheduleId);
      }
      if (schedule.status !== 'active') {
        return reject('SchedulePaused', `Schedule ${schedule.id} is paused.`);
      }
      if (state.executions.has(command.executionId)) {
        return reject('ExecutionExists', `An execution has the id ${command.executionId}.`);
      }
      const claimed = [...command.skipped, command.dueAt];
      if (!claimed.every((dueAt) => dueAt > schedule.cursor)) {
        return reject('FiringClaimed', `The firing due at ${command.dueAt} was already claimed.`);
      }
      if (schedule.activeExecutions >= schedule.definition.maxActive) {
        return reject(
          'ScheduleAtLimit',
          `Schedule ${schedule.id} already has ${schedule.activeExecutions} executions running or waiting.`,
        );
      }
      const { definition, approval } = schedule;
      return accept(
        ...(command.skipped.length === 0
          ? []
          : [
              {
                _tag: 'FiringsSkipped',
                scheduleId: schedule.id,
                dueAts: command.skipped,
              } as const,
            ]),
        {
          _tag: 'ExecutionStarted',
          scheduleId: schedule.id,
          executionId: command.executionId,
          dueAt: command.dueAt,
          catchUp: command.catchUp,
          destination: definition.destination,
          snapshot: definition.access.history ? state.destinationThrough : null,
          scope: { definition, approval },
        },
      );
    }
    case 'EndExecution': {
      const execution = state.executions.get(command.executionId);
      if (execution === undefined) {
        return reject('ExecutionNotFound', `No execution has the id ${command.executionId}.`);
      }
      if (execution.endedAt !== null) {
        return reject('ExecutionEnded', `Execution ${execution.id} has already ended.`);
      }
      if (state.executionRunInProgress) {
        return reject('ExecutionRunning', `Execution ${execution.id} still has its Run going.`);
      }
      if ((command.outcome === 'quiet') !== (command.report === null)) {
        return reject('InvalidReport', 'Only a quiet success leaves no report.');
      }
      return accept({
        _tag: 'ExecutionEnded',
        scheduleId: execution.scheduleId,
        executionId: execution.id,
        outcome: command.outcome,
        report: command.report,
      });
    }
    case 'DeliverReport': {
      const execution = state.executions.get(command.executionId);
      if (execution === undefined) {
        return reject('ExecutionNotFound', `No execution has the id ${command.executionId}.`);
      }
      if (execution.report === null || execution.endedAt === null) {
        return reject('NothingToDeliver', `Execution ${execution.id} has no report to deliver.`);
      }
      if (execution.deliveredAt !== null) {
        return reject('ReportDelivered', `The report of execution ${execution.id} was delivered.`);
      }
      if (state.destinationBusy) {
        return reject(
          'ThreadBusy',
          `Thread ${execution.destination} has a Run in progress, so the report waits.`,
        );
      }
      const name = state.schedules.get(execution.scheduleId)?.definition.name ?? '';
      const delivered = {
        _tag: 'ReportDelivered',
        threadId: execution.destination,
        scheduleId: execution.scheduleId,
        executionId: execution.id,
        scheduleName: name,
        report: execution.report,
      } as const;
      // A delivered report returns a settled Thread to the owner's list.
      return state.destinationSettled
        ? accept(delivered, { _tag: 'ThreadReturned', threadId: execution.destination })
        : accept(delivered);
    }
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}
