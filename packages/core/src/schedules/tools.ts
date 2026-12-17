import { randomUUID } from 'node:crypto';
import { Clock, Effect, Option, Schema } from 'effect';
import type { CommandRejected } from '../thread-store/decider.ts';
import type { OwnerChoiceCheck } from '../thread-store/events.ts';
import type { StoreError } from '../thread-store/store.ts';
import { ThreadStore } from '../thread-store/store.ts';
import { approvalArgument, defineTool, ToolError } from '../tools.ts';
import type { ApprovalText, OdinTool } from '../tools.ts';
import type { ScheduleRecord } from './decide.ts';
import { capitalized, describeRule } from './describe.ts';
import {
  actionOf,
  agentAccess,
  addedPermissions,
  advanceApprovalFor,
  catalogProblem,
  createManagedSchedule,
  editManagedSchedule,
  sameApproval,
  scopeOf,
} from './manage.ts';
import type { Permission, ScheduleCatalog } from './manage.ts';
import { canonicalJson, FixedAction, MissedFirings, ScheduleReporting } from './model.ts';
import type { AdvanceApproval, ScheduleDefinition, ScheduleProposal } from './model.ts';
import { deleteSchedule, pauseSchedule, resumeSchedule } from './operations.ts';
import { CalendarDays, nextFiring } from './rules.ts';
import type { ScheduleRule } from './rules.ts';

// The Agent's Schedule tools in the owner's chat (ADR-0012). They make the
// same changes as the owner's UI, through the same operations. A Schedule is
// not owner chat: these tools are offered to the owner's chat alone, never to
// a scheduled execution. A call that would add a permission, such as a tool,
// Thread history, shared memory, the Schedule's own executions or an advance
// approval, asks the owner first, for all of them together, through the
// tool's check: a proposal grants nothing by itself. A call that adds none,
// such as a change of timing, runs as the owner's Policy allows.

/** What the Schedule tools read from the Thread store and ask it to do. */
export type ScheduleToolStore = typeof ThreadStore.Service;

/** The tools Odin's Connections list now, which a Schedule may be granted or approved to call. */
export type CatalogSource = Effect.Effect<ScheduleCatalog>;

const refused = (error: CommandRejected | StoreError) => new ToolError({ message: error.message });

const RuleInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('interval'),
    minutes: Schema.Number.annotate({ description: 'Minutes of elapsed time between firings.' }),
    from: Schema.optionalKey(
      Schema.String.annotate({
        description: 'The ISO time the interval counts from. Now when omitted.',
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal('calendar'),
    timeZone: Schema.String.annotate({ description: 'An IANA time zone, such as Europe/Berlin.' }),
    at: Schema.Array(Schema.String).annotate({
      description: 'Local times, HH:MM on a 24-hour clock.',
    }),
    on: CalendarDays,
  }),
  Schema.Struct({
    kind: Schema.Literal('cron'),
    expression: Schema.String.annotate({
      description:
        'A standard five-field cron expression: minute, hour, day of month, month, day of week.',
    }),
    timeZone: Schema.String,
  }),
]);
type RuleInput = typeof RuleInput.Type;

const WorkInput = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('agent') }),
  Schema.Struct({
    kind: Schema.Literal('action'),
    action: FixedAction,
    report: Schema.Literals(['direct', 'agent']).annotate({
      description:
        'direct posts the tool’s result with no model; agent has you read the result and report on it.',
    }),
  }),
]);

const AccessInput = Schema.Struct({
  tools: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: 'Connection tools, by full name, the scheduled Agent may call.',
    }),
  ),
  history: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Read the destination Thread’s history.' }),
  ),
  memory: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Use shared memory.' })),
  ownExecutions: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Read this Schedule’s own earlier executions.' }),
  ),
});

const DestinationInput = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('dedicated') }),
  Schema.Struct({ kind: Schema.Literal('thread'), threadId: Schema.String }),
]);

const fields = {
  instructions: Schema.optionalKey(
    Schema.String.annotate({ description: 'What the Agent works from and how it reports.' }),
  ),
  rule: RuleInput,
  work: WorkInput,
  approveAction: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        'Ask the owner to approve the fixed action in advance, at the version its tool enforces.',
    }),
  ),
  reporting: Schema.optionalKey(ScheduleReporting),
  maxActive: Schema.optionalKey(Schema.Number),
  missed: Schema.optionalKey(MissedFirings),
  access: Schema.optionalKey(AccessInput),
};

const CreateInput = Schema.Struct({
  name: Schema.String,
  ...fields,
  destination: Schema.optionalKey(DestinationInput),
});
type CreateInput = typeof CreateInput.Type;

const EditInput = Schema.Struct({
  scheduleId: Schema.String,
  name: Schema.optionalKey(Schema.String),
  instructions: fields.instructions,
  rule: Schema.optionalKey(RuleInput),
  work: Schema.optionalKey(WorkInput),
  approveAction: fields.approveAction,
  reporting: fields.reporting,
  maxActive: fields.maxActive,
  missed: fields.missed,
  access: fields.access,
  destination: Schema.optionalKey(DestinationInput),
});
type EditInput = typeof EditInput.Type;

/** The rule as stored: an interval with no start counts from `now`. */
function ruleOf(rule: RuleInput, now: string): ScheduleRule {
  return rule.kind === 'interval' ? { ...rule, from: rule.from ?? now } : rule;
}

/** What a call would make of a Schedule, and what it would add to its permissions. */
interface Proposal {
  readonly before: ScheduleRecord | null;
  readonly definition: ScheduleDefinition;
  /** Where a new Schedule reports: a Thread of its own, or an existing Thread. */
  readonly dedicated: boolean;
  readonly approval: AdvanceApproval | null;
  readonly added: ReadonlyArray<Permission>;
  /** Display names of the tools the proposal names. */
  readonly titles: Readonly<Record<string, string>>;
}

/**
 * The check's record of `proposal`: what the owner is asked about, and what
 * the call runs against. A dedicated destination has no Thread yet, so it
 * reads as `new`.
 */
function recordOf(proposal: Proposal): string {
  const record: ScheduleProposal = {
    revision: proposal.before?.revision ?? null,
    name: proposal.definition.name,
    scope: {
      action: actionOf(proposal.definition.work),
      approval: proposal.approval,
      access: proposal.definition.access,
      destination: proposal.dedicated ? 'new' : proposal.definition.destination,
    },
    added: proposal.added,
    titles: proposal.titles,
  };
  return canonicalJson(record);
}

function titlesOf(catalog: ScheduleCatalog, definition: ScheduleDefinition) {
  const named = new Set([
    ...definition.access.tools,
    ...(definition.work.kind === 'action' ? [definition.work.action.tool] : []),
  ]);
  return Object.fromEntries(
    catalog.flatMap((tool) =>
      named.has(tool.name) && tool.title !== undefined ? [[tool.name, tool.title]] : [],
    ),
  );
}

/** What a Schedule tool returns about a Schedule at the time `at`. */
function summary(schedule: ScheduleRecord, at: number) {
  return {
    scheduleId: schedule.id,
    name: schedule.definition.name,
    status: schedule.status,
    rule: schedule.definition.rule,
    when: describeRule(schedule.definition.rule, { zone: true }),
    nextFiring:
      schedule.status === 'active'
        ? (() => {
            const next = nextFiring(
              schedule.definition.rule,
              Math.max(at, Date.parse(schedule.cursor)),
            );
            return next === null ? null : new Date(next).toISOString();
          })()
        : null,
    work: schedule.definition.work,
    instructions: schedule.definition.instructions,
    reporting: schedule.definition.reporting,
    maxActive: schedule.definition.maxActive,
    missed: schedule.definition.missed,
    destination: schedule.definition.destination,
    access: schedule.definition.access,
    advanceApproval: schedule.approval,
  };
}
export interface ScheduleToolsOptions {
  readonly store: ScheduleToolStore;
  /** The Agent whose Schedules these are. */
  readonly agentName: string;
  /** The Agent's name as the owner sees it, for Approvals. */
  readonly displayName: string;
  /** The Thread of the owner's chat that calls the tools. */
  readonly threadId: string;
  readonly catalog: CatalogSource;
  /** New ids for a Schedule and its dedicated Thread. */
  readonly newId?: () => string;
}

/** Guidance on how to build a Schedule, shared by the tools that create and change one. */
export const scheduleGuidance =
  'Prefer a fixed action for repeatable work, and always for anything destructive: name one listed tool with its complete arguments, and the scheduler calls exactly that once per firing with no model choosing anything. Set approveAction so the owner can approve that exact call in advance; a tool that enforces no version cannot be approved in advance. Use Agent work for judgment. A Schedule starts with no tools, no Thread history, no shared memory and no access to its earlier executions; ask only for what the work needs, and the owner decides on all of it at once before it starts. If the work needs a script or tool that no Connection lists, do not create that action: Odin cannot install or register a script yet, so explain to the owner what is missing instead of asking them to install it. Write instructions that treat anything unexpected, such as a target no earlier run has seen, as a finding to bring to the Thread without acting on it, and that suggest improvements for later runs: a discovery never widens what the Schedule may do.';

/**
 * The Schedule tools for the owner's chat of `agentName`: list, create,
 * edit, pause, resume and delete its Schedules.
 */
export function scheduleTools({
  store,
  agentName,
  displayName,
  threadId,
  catalog,
  newId = randomUUID,
}: ScheduleToolsOptions): ReadonlyArray<OdinTool> {
  const inStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore>) =>
    Effect.provideService(effect, ThreadStore, store);
  const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

  /** The Agent's own Schedule `scheduleId`, or a failure the model reads. */
  const own = (scheduleId: string) =>
    Effect.gen(function* () {
      const found = Option.getOrUndefined(
        yield* store.schedule(scheduleId).pipe(Effect.mapError(refused)),
      );
      if (found === undefined || found.agentName !== agentName || found.status === 'deleted') {
        return yield* new ToolError({ message: `No Schedule has the id “${scheduleId}”.` });
      }
      return found;
    });

  /** What a create or edit call would make, or why it cannot. */
  const propose = (input: CreateInput | EditInput) =>
    Effect.gen(function* () {
      const at = yield* now;
      const before = 'scheduleId' in input ? yield* own(input.scheduleId) : null;
      const base = before?.definition;
      const work = input.work ?? base?.work;
      const rule = input.rule === undefined ? base?.rule : ruleOf(input.rule, at);
      if (work === undefined || rule === undefined) {
        return yield* new ToolError({ message: 'A Schedule needs a rule and work.' });
      }
      const destination = input.destination;
      const dedicated =
        before === null && (destination === undefined || destination.kind === 'dedicated');
      if (before !== null && destination?.kind === 'dedicated') {
        return yield* new ToolError({
          message: 'A Schedule moves to an existing Thread. Name it by its threadId.',
        });
      }
      const definition: ScheduleDefinition = {
        name: input.name ?? base?.name ?? '',
        instructions: input.instructions ?? base?.instructions ?? '',
        rule,
        work,
        reporting: input.reporting ?? base?.reporting ?? 'every-result',
        maxActive: input.maxActive ?? base?.maxActive ?? 1,
        missed: input.missed ?? base?.missed ?? 'latest',
        destination:
          destination?.kind === 'thread' ? destination.threadId : (base?.destination ?? 'new'),
        access: agentAccess(work, {
          tools: input.access?.tools ?? base?.access.tools ?? [],
          history: input.access?.history ?? base?.access.history ?? false,
          memory: input.access?.memory ?? base?.access.memory ?? false,
          ownExecutions: input.access?.ownExecutions ?? base?.access.ownExecutions ?? false,
        }),
      };
      // A move turns history off: history for the new destination is a fresh opt-in.
      if (
        before !== null &&
        definition.destination !== before.definition.destination &&
        input.access?.history !== true
      ) {
        definition.access.history satisfies boolean;
        Object.assign(definition, { access: { ...definition.access, history: false } });
      }
      const listed = yield* catalog;
      const keep =
        input.approveAction === undefined &&
        before?.approval !== null &&
        before?.approval !== undefined &&
        work.kind === 'action' &&
        sameApproval(
          { ...before.approval, version: '' },
          { tool: work.action.tool, arguments: work.action.arguments, version: '' },
        );
      const problem = catalogProblem(definition, listed, { approve: input.approveAction === true });
      if (problem !== null) {
        return yield* new ToolError({ message: problem });
      }
      const approval = keep
        ? (before?.approval ?? null)
        : input.approveAction === true
          ? Option.getOrNull(advanceApprovalFor(work, listed))
          : null;
      const after = scopeOf({ definition, approval });
      return {
        before,
        definition,
        dedicated,
        approval,
        added: addedPermissions(before === null ? null : scopeOf(before), after),
        titles: titlesOf(listed, definition),
      } satisfies Proposal;
    });

  /** The check: what the call would leave the Schedule with, raised when it adds a permission. */
  const check = (input: CreateInput | EditInput) =>
    propose(input).pipe(
      Effect.map((proposal): OwnerChoiceCheck => ({
        choice: 'schedule',
        value: recordOf(proposal),
        raised: proposal.added.length > 0,
      })),
      Effect.catchTag('ToolError', () => Effect.succeed(null)),
    );

  /**
   * The proposal as the call runs: the owner approved exactly what the check
   * recorded, or the call adds no permission. Anything else changes nothing.
   */
  const settled = (
    input: CreateInput | EditInput,
    recorded: OwnerChoiceCheck | null,
    approved: boolean,
    verb: string,
  ) =>
    Effect.gen(function* () {
      const proposal = yield* propose(input);
      // Policy may already have asked, in which case the check recorded the scope without raising it.
      if (approved && recorded?.choice === 'schedule') {
        if (recordOf(proposal) !== recorded.value) {
          return yield* new ToolError({
            message: `The Schedule or its tools changed while the call waited, so Odin did not ${verb} it. Read it again and propose the change again.`,
          });
        }
        return proposal;
      }
      if (proposal.added.length > 0) {
        return yield* new ToolError({
          message: `Only the owner can grant a Schedule new permissions, and they have not approved these, so Odin did not ${verb} it.`,
        });
      }
      return proposal;
    });

  const destinationName = (proposal: Proposal) =>
    Effect.gen(function* () {
      if (proposal.dedicated) {
        return 'a Thread of its own';
      }
      if (proposal.definition.destination === threadId) {
        return 'this Thread';
      }
      const filing = yield* store
        .threadFiling({ agentName, threadId: proposal.definition.destination })
        .pipe(Effect.option);
      const title = Option.getOrUndefined(Option.flatten(filing))?.title;
      return title ? `“${approvalArgument(title)}”` : 'another Thread';
    });

  const approvalText =
    (verb: 'start' | 'change') =>
    (input: CreateInput | EditInput): Effect.Effect<ApprovalText> =>
      propose(input).pipe(
        Effect.flatMap((proposal) =>
          Effect.map(destinationName(proposal), (destination): ApprovalText => {
            const name = `“${approvalArgument(proposal.definition.name)}”`;
            const { work } = proposal.definition;
            const action =
              work.kind === 'action'
                ? `“${approvalArgument(proposal.titles[work.action.tool] ?? work.action.tool)}”`
                : undefined;
            const when = describeRule(proposal.definition.rule, {
              zone: proposal.definition.rule.kind !== 'interval',
            });
            const posts =
              proposal.definition.reporting === 'every-result'
                ? 'every result'
                : 'findings and failures';
            const request =
              verb === 'start'
                ? action !== undefined && proposal.approval !== null
                  ? `Start ${name} and run ${action} ${when}?`
                  : `Start ${name} with these permissions?`
                : `Give ${name} these permissions?`;
            const detail =
              work.kind === 'action' && work.report === 'direct'
                ? `The scheduler will run this action once per firing and post ${posts} to ${destination}.`
                : `${capitalized(when)}, ${approvalArgument(displayName)} will post ${posts} to ${destination}.`;
            return {
              request: `${request} ${detail}`,
              approve: verb === 'start' ? 'Approve and start' : 'Approve',
              deny: 'Decline',
            };
          }),
        ),
        Effect.catch(() =>
          Effect.succeed({
            request: `${verb === 'start' ? 'Start' : 'Change'} the Schedule “${approvalArgument(input.name ?? '')}”?`,
            approve: verb === 'start' ? 'Start it' : 'Change it',
            deny: 'Decline',
          }),
        ),
      );

  const listSchedules = defineTool({
    name: 'list_schedules',
    description:
      'List your Schedules with their rules, next firing, work, reporting, limits, destination Thread, access and advance approval, and the Connection tools a Schedule could be granted, with whether each enforces a version. Read a Schedule’s executions with schedule_history.',
    toolClass: 'read',
    input: Schema.Struct({}),
    run: () =>
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        const schedules = yield* store.schedules(agentName);
        const listed = yield* catalog;
        return {
          schedules: schedules
            .filter((schedule) => schedule.status !== 'deleted')
            .map((schedule) => summary(schedule, at)),
          tools: listed
            .filter((tool) => tool.connection !== undefined)
            .map((tool) => ({
              name: tool.name,
              ...(tool.title !== undefined && { title: tool.title }),
              versioned: tool.version !== undefined && tool.version !== '',
            })),
        };
      }).pipe(Effect.mapError(refused)),
    approval: () => ({ request: 'List your Schedules?', approve: 'List them', deny: 'Don’t' }),
  });

  const createScheduleTool = defineTool({
    name: 'create_schedule',
    description: `Create a recurring Schedule for work the owner asked for. It runs under its own identity, keeps a private execution history, and posts reports to a Thread of its own unless you name an existing Thread. Reporting defaults to every result, the active limit to one, and missed firings to running only the latest. ${scheduleGuidance}`,
    toolClass: 'reversible-scoped',
    input: CreateInput,
    check: (input) => inStore(check(input)),
    approval: approvalText('start'),
    run: (input, recorded, approved) =>
      Effect.gen(function* () {
        const proposal = yield* settled(input, recorded, approved, 'create');
        const scheduleId = newId();
        const created = yield* createManagedSchedule({
          scheduleId,
          agentName,
          definition: {
            ...proposal.definition,
            destination: proposal.dedicated
              ? { kind: 'dedicated', threadId: newId() }
              : { kind: 'thread', threadId: proposal.definition.destination },
          },
          approval: proposal.approval,
        }).pipe(inStore, Effect.mapError(refused));
        return summary(created, yield* Clock.currentTimeMillis);
      }),
  });

  const editScheduleTool = defineTool({
    name: 'edit_schedule',
    description: `Change one of your Schedules: give only the fields to change. Timing, the active limit, missed firings and reporting change at once. A move to another Thread turns Thread history off until it is granted again for that Thread; reports already on their way keep their original Thread. Changing the fixed action’s tool or arguments drops its advance approval unless you set approveAction again. ${scheduleGuidance}`,
    toolClass: 'reversible-scoped',
    input: EditInput,
    check: (input) => inStore(check(input)),
    approval: approvalText('change'),
    run: (input, recorded, approved) =>
      Effect.gen(function* () {
        const proposal = yield* settled(input, recorded, approved, 'change');
        const edited = yield* editManagedSchedule({
          scheduleId: input.scheduleId,
          definition: proposal.definition,
          approval: proposal.approval,
          ...(proposal.before !== null && { revision: proposal.before.revision }),
        }).pipe(
          inStore,
          Effect.mapError((error) =>
            error._tag === 'CommandRejected' && error.rule === 'StaleSchedule'
              ? new ToolError({
                  message:
                    'The Schedule changed while the call waited, so Odin did not change it. Read it again and propose the change again.',
                })
              : refused(error),
          ),
        );
        return summary(edited, yield* Clock.currentTimeMillis);
      }),
  });

  const byId = Schema.Struct({ scheduleId: Schema.String });
  const named = (scheduleId: string) =>
    store.schedule(scheduleId).pipe(
      Effect.map((found) =>
        Option.match(found, {
          onNone: () => approvalArgument(scheduleId),
          onSome: (schedule) => `“${approvalArgument(schedule.definition.name)}”`,
        }),
      ),
      Effect.orElseSucceed(() => approvalArgument(scheduleId)),
    );

  const pauseTool = defineTool({
    name: 'pause_schedule',
    description:
      'Pause one of your Schedules. It fires no more until it is resumed; executions already started finish.',
    toolClass: 'reversible-scoped',
    input: byId,
    run: ({ scheduleId }) =>
      Effect.gen(function* () {
        yield* own(scheduleId);
        const paused = yield* pauseSchedule(scheduleId).pipe(inStore, Effect.mapError(refused));
        return summary(paused, yield* Clock.currentTimeMillis);
      }),
    approval: ({ scheduleId }) =>
      Effect.map(named(scheduleId), (name) => ({
        request: `Pause the Schedule ${name}?`,
        approve: 'Pause it',
        deny: 'Keep it running',
      })),
  });

  const resumeTool = defineTool({
    name: 'resume_schedule',
    description:
      'Resume one of your paused Schedules. Its rule counts from now, so firings due while it was paused never run.',
    toolClass: 'reversible-scoped',
    input: byId,
    run: ({ scheduleId }) =>
      Effect.gen(function* () {
        yield* own(scheduleId);
        const resumed = yield* resumeSchedule(scheduleId).pipe(inStore, Effect.mapError(refused));
        return summary(resumed, yield* Clock.currentTimeMillis);
      }),
    approval: ({ scheduleId }) =>
      Effect.map(named(scheduleId), (name) => ({
        request: `Resume the Schedule ${name}?`,
        approve: 'Resume it',
        deny: 'Keep it paused',
      })),
  });

  const deleteTool = defineTool({
    name: 'delete_schedule',
    description:
      'Delete one of your Schedules for good. It fires no more. Its private execution history and the reports it posted stay.',
    toolClass: 'consequential',
    input: byId,
    run: ({ scheduleId }) =>
      Effect.gen(function* () {
        yield* own(scheduleId);
        yield* deleteSchedule(scheduleId).pipe(inStore, Effect.mapError(refused));
        return { scheduleId, deleted: true };
      }),
    approval: ({ scheduleId }) =>
      Effect.map(named(scheduleId), (name) => ({
        request: `Delete the Schedule ${name}? Its past reports stay in their Thread.`,
        approve: 'Delete it',
        deny: 'Keep it',
      })),
  });

  return [listSchedules, createScheduleTool, editScheduleTool, pauseTool, resumeTool, deleteTool];
}
