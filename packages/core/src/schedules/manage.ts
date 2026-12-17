import { Effect, Option } from 'effect';
import type { Command } from '../thread-store/decider.ts';
import { CommandRejected } from '../thread-store/decider.ts';
import type { StoreError } from '../thread-store/store.ts';
import { ThreadStore } from '../thread-store/store.ts';
import type { ScheduleRecord } from './decide.ts';
import { canonicalJson } from './model.ts';
import type {
  AdvanceApproval,
  FixedAction,
  ScheduleAccess,
  ScheduleDefinition,
  ScheduleWork,
} from './model.ts';
import { createSchedule } from './operations.ts';
import type { ScheduleInput } from './operations.ts';

// What managing a Schedule means beyond its stored commands, shared by the
// owner's UI and the Agent's Schedule tools so that both decide alike
// (ADR-0012): which tools a Schedule may be given, what a change would add
// to its permissions, and one transaction for each change with its advance
// approval. Only the owner grants a permission: the UI is the owner's own
// hand, and a tool asks the owner for every permission a call would add.

/** A tool a Schedule may be granted or approved to call: one a Connection lists now. */
export interface CatalogTool {
  /** The full name, `<connection>_<tool>`. */
  readonly name: string;
  /** The name the tool's server gives it for people, such as “Check disk usage”. */
  readonly title?: string;
  /** The version the tool enforces when it runs; none for a tool that enforces none. */
  readonly version?: string;
  readonly connection?: string;
}

/** The tools Odin's Connections list now. */
export type ScheduleCatalog = ReadonlyArray<CatalogTool>;

/**
 * What a Schedule may do: the scheduler's fixed action, if any, and its
 * advance approval; the Agent's access; and the destination its history
 * access is for. The fixed action is the scheduler's own call and is never
 * one of the Agent's tools: `access.tools` alone grants those.
 */
export interface ScheduleScope {
  readonly action: FixedAction | null;
  readonly approval: AdvanceApproval | null;
  readonly access: ScheduleAccess;
  readonly destination: string;
}

/**
 * One permission only the owner grants a Schedule. `action` is the
 * scheduler's fixed call, exactly as named, with its advance approval when
 * the owner is asked for one: naming an action never lets the scheduler run
 * it, even a read, until the owner has approved that tool and those
 * arguments.
 */
export type Permission =
  | {
      readonly kind: 'action';
      readonly action: FixedAction;
      readonly approval: AdvanceApproval | null;
    }
  | { readonly kind: 'tool'; readonly tool: string }
  | { readonly kind: 'history'; readonly destination: string }
  | { readonly kind: 'memory' }
  | { readonly kind: 'own-executions' };

/**
 * The access `work` gives the Agent: none for a direct report, which runs no
 * Agent, so reporting through the Agent again asks for each grant.
 */
export function agentAccess(work: ScheduleWork, access: ScheduleAccess): ScheduleAccess {
  return work.kind === 'action' && work.report === 'direct'
    ? { tools: [], history: false, memory: false, ownExecutions: false }
    : access;
}

/** The scope a Schedule's definition gives, even one stored with grants its work cannot use. */
export function scopeOf(schedule: Pick<ScheduleRecord, 'definition' | 'approval'>): ScheduleScope {
  const { work, access, destination } = schedule.definition;
  return {
    action: actionOf(work),
    approval: schedule.approval,
    access: agentAccess(work, access),
    destination,
  };
}

/** The scheduler's fixed call of `work`, or null for Agent work. */
export function actionOf(work: ScheduleWork): FixedAction | null {
  return work.kind === 'action' ? work.action : null;
}

/** Whether two advance approvals name the same tool, the same complete arguments and the same version. */
export function sameApproval(a: AdvanceApproval | null, b: AdvanceApproval | null): boolean {
  return a === null || b === null ? a === b : canonicalJson(a) === canonicalJson(b);
}

/**
 * The permissions `after` has that `before` lacks, in the order an Approval
 * lists them: the fixed action, each tool, destination history, shared
 * memory, and the Schedule's own executions. Removing a permission adds
 * none. History is granted for one destination, so a move needs it again.
 * A new Schedule's `before` is null.
 */
export function addedPermissions(
  before: ScheduleScope | null,
  after: ScheduleScope,
): ReadonlyArray<Permission> {
  const had = before?.access;
  const added: Array<Permission> = [];
  const newAction =
    after.action !== null &&
    (before === null ||
      before.action === null ||
      canonicalJson(before.action) !== canonicalJson(after.action));
  const newApproval =
    after.approval !== null && !sameApproval(before?.approval ?? null, after.approval);
  if (after.action !== null && (newAction || newApproval)) {
    added.push({ kind: 'action', action: after.action, approval: after.approval });
  }
  for (const tool of after.access.tools) {
    if (!had?.tools.includes(tool)) {
      added.push({ kind: 'tool', tool });
    }
  }
  if (
    after.access.history &&
    !(had?.history === true && before?.destination === after.destination)
  ) {
    added.push({ kind: 'history', destination: after.destination });
  }
  if (after.access.memory && had?.memory !== true) {
    added.push({ kind: 'memory' });
  }
  if (after.access.ownExecutions && had?.ownExecutions !== true) {
    added.push({ kind: 'own-executions' });
  }
  return added;
}

/**
 * The advance approval of `work`'s fixed action at the version its tool
 * lists now, or none for Agent work and for a tool that is not listed or
 * enforces no version.
 */
export function advanceApprovalFor(
  work: ScheduleWork,
  catalog: ScheduleCatalog,
): Option.Option<AdvanceApproval> {
  if (work.kind !== 'action') {
    return Option.none();
  }
  const version = catalog.find((tool) => tool.name === work.action.tool)?.version;
  return version === undefined || version === ''
    ? Option.none()
    : Option.some({ tool: work.action.tool, arguments: work.action.arguments, version });
}

/**
 * Why `definition` cannot be given what it asks for from the tools listed
 * now, or null when it can. A fixed action needs a listed tool: Odin cannot
 * yet install a script, so a missing one is explained, never worked around.
 * With `approve`, the action's tool must enforce a version.
 */
export function catalogProblem(
  definition: Pick<ScheduleDefinition, 'work' | 'access'>,
  catalog: ScheduleCatalog,
  { approve }: { readonly approve: boolean },
): string | null {
  const listed = (name: string) => catalog.find((tool) => tool.name === name);
  const { work } = definition;
  if (work.kind === 'action') {
    const tool = listed(work.action.tool);
    if (tool === undefined) {
      return `No tool named ${work.action.tool} is available. Odin can’t install or register a script yet, so this action stays inactive. Use a tool that is listed, or have the Agent do the work.`;
    }
    if (approve && (tool.version === undefined || tool.version === '')) {
      return `${tool.name} enforces no version, so it can’t be approved in advance. It stays under your ordinary Policy.`;
    }
  } else if (approve) {
    return 'Only a fixed action can be approved in advance.';
  }
  for (const name of definition.access.tools) {
    if (listed(name)?.connection === undefined) {
      return `No Connection lists a tool named ${name}, so it can’t be granted.`;
    }
  }
  return null;
}

type Failure = CommandRejected | StoreError;

function current(scheduleId: string): Effect.Effect<ScheduleRecord, Failure, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const found = yield* store.schedule(scheduleId);
    if (Option.isNone(found) || found.value.status === 'deleted') {
      return yield* new CommandRejected({
        rule: 'ScheduleNotFound',
        message: `No Schedule has the id ${scheduleId}.`,
      });
    }
    return found.value;
  });
}

/**
 * Creates a Schedule with its advance approval, if any, as one change: a
 * refused approval leaves no Schedule behind. The caller has decided that the
 * owner granted everything `definition` and `approval` ask for.
 */
export function createManagedSchedule({
  scheduleId,
  agentName,
  definition,
  approval,
  active = true,
}: {
  readonly scheduleId: string;
  readonly agentName: string;
  readonly definition: ScheduleInput;
  readonly approval: AdvanceApproval | null;
  readonly active?: boolean;
}): Effect.Effect<ScheduleRecord, Failure, ThreadStore> {
  return Effect.gen(function* () {
    if (approval === null) {
      return yield* createSchedule({ scheduleId, agentName, definition, active });
    }
    const store = yield* ThreadStore;
    const at = new Date(yield* Effect.clockWith((clock) => clock.currentTimeMillis)).toISOString();
    const { destination } = definition;
    yield* store.executeAll([
      ...(destination.kind === 'dedicated'
        ? [{ _tag: 'OpenThread' as const, threadId: destination.threadId, agentName }]
        : []),
      {
        _tag: 'CreateSchedule',
        scheduleId,
        agentName,
        definition: { ...definition, destination: destination.threadId },
        active,
        at,
      },
      { _tag: 'GrantAdvanceApproval', scheduleId, approval },
    ]);
    return yield* current(scheduleId);
  });
}

/**
 * Replaces a Schedule's definition and sets its advance approval to
 * `approval` (null for none), as one change. A move turns history off; a
 * history opt-in in the same change is then the fresh opt-in for the new
 * destination. `revision`, when given, refuses the change if the Schedule
 * changed since it was read. The caller has decided that the owner granted
 * every permission the change adds.
 */
export function editManagedSchedule({
  scheduleId,
  definition,
  approval,
  revision,
}: {
  readonly scheduleId: string;
  readonly definition: ScheduleDefinition;
  readonly approval: AdvanceApproval | null;
  readonly revision?: string;
}): Effect.Effect<ScheduleRecord, Failure, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const before = yield* current(scheduleId);
    const at = new Date(yield* Effect.clockWith((clock) => clock.currentTimeMillis)).toISOString();
    const moved = definition.destination !== before.definition.destination;
    const commands: Array<Command> = [
      { _tag: 'EditSchedule', scheduleId, definition, at, revision },
      // The move turned history off; this is the opt-in for the new destination.
      ...(moved && definition.access.history
        ? [{ _tag: 'EditSchedule' as const, scheduleId, definition, at }]
        : []),
    ];
    if (approval === null) {
      commands.push({ _tag: 'RevokeAdvanceApproval', scheduleId });
    } else if (!sameApproval(before.approval, approval)) {
      commands.push({ _tag: 'GrantAdvanceApproval', scheduleId, approval });
    } else if (
      before.definition.work.kind === 'action' &&
      definition.work.kind === 'action' &&
      canonicalJson(before.definition.work.action) !== canonicalJson(definition.work.action)
    ) {
      // The edit drops an approval of the old action; the new one names the new action.
      commands.push({ _tag: 'GrantAdvanceApproval', scheduleId, approval });
    }
    yield* store.executeAll(commands);
    return yield* current(scheduleId);
  });
}
