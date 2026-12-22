import { createHash, randomUUID } from 'node:crypto';
import {
  CommandRejected,
  ThreadStore,
  advanceApprovalFor,
  catalogProblem,
  createManagedSchedule,
  deleteSchedule,
  editManagedSchedule,
  leftOut,
  nextFiring,
  pauseSchedule,
  resumeSchedule,
  sameApproval,
} from '@odin/core';
import type {
  AdvanceApproval,
  Approval,
  ExecutionRecord,
  ScheduleCatalog,
  ScheduleRecord,
} from '@odin/core';
import { Clock, Context, Effect, Option, Schema } from 'effect';
import { ScheduleChange } from '../schedule-api.ts';
import type {
  ExecutionDetail,
  ExecutionView,
  ScheduleDraft,
  ScheduleView,
  SchedulesView,
} from '../schedule-api.ts';
import { connectionsFor, threadStoreFor } from './chat.ts';
import { loadConfig } from './config.ts';
import { scheduleCatalog } from './schedules.ts';

// The owner's Schedules over HTTP (docs/thread-store.md, "Managing
// Schedules"). The owner's UI is the owner's own hand, so a change it sends
// takes effect as sent: it needs no Approval, and it uses the same
// operations and the same checks against the Connections' tools as the
// Agent's Schedule tools.

type Store = typeof ThreadStore.Service;

const decodeChange = Schema.decodeUnknownOption(ScheduleChange);

/** How many executions of a Schedule its page lists at once, and how many more each load adds. */
const pageSize = 40;

/** The executions `?runs=` asks for: a whole number of pages, at least one. */
export function runWindow(asked: string | null) {
  const runs = Number(asked);
  // Leave room for the extra row that signals whether another page exists.
  const rounded = Math.ceil(runs / pageSize) * pageSize;
  return Number.isSafeInteger(runs) && runs > pageSize && Number.isSafeInteger(rounded + 1)
    ? rounded
    : pageSize;
}

/** The Agent's Threads with their titles, newest activity first. */
function threadTitles(store: Store, agentName: string) {
  return Effect.map(store.chatView(agentName), (view) =>
    view.threads.map(({ threadId, title }) => ({ threadId, title })),
  );
}

function scheduleView(
  schedule: ScheduleRecord,
  {
    now,
    titles,
    waiting,
  }: {
    readonly now: number;
    readonly titles: ReadonlyMap<string, string>;
    readonly waiting: number;
  },
): ScheduleView {
  const next =
    schedule.status === 'active'
      ? nextFiring(schedule.definition.rule, Math.max(Date.parse(schedule.cursor), now - 60_000))
      : null;
  return {
    id: schedule.id,
    status: schedule.status === 'paused' ? 'paused' : 'active',
    definition: schedule.definition,
    approval: schedule.approval,
    revision: schedule.revision,
    nextFiring: next === null ? null : new Date(next).toISOString(),
    waiting,
    destinationTitle: titles.get(schedule.definition.destination) || schedule.definition.name,
  };
}

/** Where an execution stands: its private Run running, waiting for the owner, or ended. */
function stateOf(store: Store, execution: ExecutionRecord) {
  return Effect.gen(function* () {
    if (execution.endedAt !== null) {
      return 'ended' as const;
    }
    const run = Option.getOrUndefined(yield* store.run(execution.id));
    return run?.status === 'waiting' ? ('waiting' as const) : ('running' as const);
  });
}

function executionView(
  store: Store,
  execution: ExecutionRecord,
  titles: ReadonlyMap<string, string>,
  approvals?: ReadonlyArray<Approval>,
) {
  return Effect.gen(function* () {
    const state = yield* stateOf(store, execution);
    const pending =
      state === 'waiting'
        ? (approvals ?? (yield* store.approvals(execution.id))).find(
            (approval) => approval.state.kind === 'waiting',
          )
        : undefined;
    return {
      id: execution.id,
      dueAt: execution.dueAt,
      startedAt: execution.startedAt,
      endedAt: execution.endedAt,
      deliveredAt: execution.deliveredAt,
      destination: execution.destination,
      destinationTitle: titles.get(execution.destination) || execution.scope.definition.name,
      catchUp: execution.catchUp,
      outcome: execution.outcome,
      state,
      ...(pending && { waitingSince: pending.requestedAt }),
      finding:
        execution.outcome === 'reported' &&
        execution.scope.definition.reporting === 'findings-and-failures',
    } satisfies ExecutionView;
  });
}

/** The question and the arguments of an Approval whose request leaves some of them out. */
function completeArguments(
  { toolCallId, toolName, text: { request } }: Approval,
  calls: ReadonlyArray<{ readonly id: string; readonly arguments: string }>,
) {
  const argumentsText = calls.find(({ id }) => id === toolCallId)?.arguments ?? '';
  const question = leftOut({ toolName, request, argumentsText });
  return question === undefined ? {} : { question, arguments: argumentsText };
}

function executionDetail(
  store: Store,
  execution: ExecutionRecord,
  titles: ReadonlyMap<string, string>,
) {
  return Effect.gen(function* () {
    const calls = yield* store.runToolCalls(execution.id);
    const messages = yield* store.threadMessages(execution.id);
    const approvals = yield* store.approvals(execution.id);
    const view = yield* executionView(store, execution, titles, approvals);
    const { work } = execution.scope.definition;
    return {
      ...view,
      work,
      approved: execution.scope.approval,
      toolCalls: calls.map((call, index) => ({
        id: call.id,
        name: call.name,
        arguments: call.arguments,
        decision: call.decision,
        advanceApproval: call.advanceApproval !== null,
        outcome: call.outcome,
        durationMs: call.durationMs,
        result: call.content,
        fixed: work.kind === 'action' && index === 0 && call.replyStep === 1,
      })),
      replies: messages.flatMap((message) =>
        message.role === 'assistant' && message.text !== '' ? [message.text] : [],
      ),
      approvals: approvals.map((approval) => ({
        id: approval.id,
        toolCallId: approval.toolCallId,
        toolName: approval.toolName,
        ...approval.text,
        ...completeArguments(approval, calls),
        why: approval.why,
        requestedAt: approval.requestedAt,
        state:
          approval.state.kind === 'answered'
            ? approval.state.answer
            : approval.state.kind === 'waiting'
              ? 'waiting'
              : 'retired',
        ...(approval.state.kind === 'answered' && { answeredAt: approval.state.answeredAt }),
      })),
      report: execution.report,
      failure: yield* store.failureReason(execution.id),
    } satisfies ExecutionDetail;
  });
}

/**
 * Reads the hosted Agent's Schedules, and with `scheduleId` that Schedule's
 * newest executions (`runs` of them, 40 by default) and skipped firings, and
 * with `executionId` one execution in full. A Schedule or an execution of another Agent reads as absent.
 */
export function respondToSchedules(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const config = yield* loadConfig;
    const store = Context.get(yield* threadStoreFor(config), ThreadStore);
    const id = yield* store.hostedId;
    if (Option.isNone(id)) {
      return Response.json({ error: 'The Agent has no settings.' }, { status: 500 });
    }
    const query = new URL(request.url).searchParams;
    const scheduleId = query.get('scheduleId');
    const executionId = query.get('executionId');
    const runs = runWindow(query.get('runs'));
    const revision = yield* store.revision;
    const catalog = yield* scheduleCatalog(connectionsFor(config));
    const now = yield* Clock.currentTimeMillis;
    // A next firing moves with the clock as well as with the log.
    const tag = createHash('sha256')
      .update(
        JSON.stringify([
          id.value,
          scheduleId,
          executionId,
          runs,
          revision,
          catalog,
          Math.floor(now / 60_000),
        ]),
      )
      .digest('hex');
    const headers = { 'Cache-Control': 'private, no-cache', ETag: `"${tag}"` };
    if (request.headers.get('If-None-Match') === headers.ETag) {
      return new Response(null, { status: 304, headers });
    }
    const threads = yield* threadTitles(store, id.value);
    const titles = new Map(threads.map(({ threadId, title }) => [threadId, title]));
    const active = yield* store.activeExecutions;
    const waitingBy = new Map<string, number>();
    for (const execution of active) {
      if ((yield* stateOf(store, execution)) === 'waiting') {
        waitingBy.set(execution.scheduleId, (waitingBy.get(execution.scheduleId) ?? 0) + 1);
      }
    }
    const schedules = (yield* store.schedules(id.value)).filter(
      (schedule) => schedule.status !== 'deleted',
    );
    const selected = schedules.find((schedule) => schedule.id === scheduleId);
    // One more than the window says whether earlier runs remain.
    const listed =
      selected === undefined
        ? []
        : yield* store.executions({ scheduleId: selected.id, limit: runs + 1 });
    const executions = yield* Effect.forEach(listed.slice(0, runs), (execution) =>
      executionView(store, execution, titles),
    );
    const chosen =
      selected === undefined || executionId === null
        ? undefined
        : Option.getOrUndefined(yield* store.execution(executionId));
    const view: SchedulesView = {
      schedules: schedules.map((schedule) =>
        scheduleView(schedule, { now, titles, waiting: waitingBy.get(schedule.id) ?? 0 }),
      ),
      catalog,
      threads,
      executions,
      moreRuns: listed.length > runs,
      skipped: selected === undefined ? [] : yield* store.skippedFirings(selected.id, pageSize),
      execution:
        chosen === undefined || chosen.scheduleId !== selected?.id
          ? null
          : yield* executionDetail(store, chosen, titles),
    };
    return Response.json(view, { headers });
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(error.message);
        return Response.json({ error: error.message }, { status: 500 });
      }),
    ),
  );
}

/** The definition a draft makes, with `destination` as its Thread. */
function definitionOf(draft: ScheduleDraft, destination: string) {
  const { approval: _approval, ...definition } = draft;
  return { ...definition, destination };
}

const refuse = (message: string) => new CommandRejected({ rule: 'InvalidSchedule', message });

/**
 * The advance approval a draft asks for, or the sentence that refuses it:
 * the approval the Schedule has, when it names the same action and the
 * version the owner saw, or a new one at the version the tool enforces now,
 * which must be the version the owner saw.
 */
function approvalOf(
  draft: ScheduleDraft,
  catalog: ScheduleCatalog,
  current: AdvanceApproval | null = null,
) {
  return Effect.gen(function* () {
    const problem = catalogProblem(draft, catalog, { approve: draft.approval !== null });
    if (problem !== null) {
      return yield* refuse(problem);
    }
    if (draft.approval === null || draft.work.kind !== 'action') {
      return null;
    }
    const seen = { ...draft.work.action, version: draft.approval.version };
    if (current !== null && sameApproval(current, seen)) {
      return current;
    }
    const listed = Option.getOrNull(advanceApprovalFor(draft.work, catalog));
    if (listed === null || listed.version !== draft.approval.version) {
      return yield* refuse(
        `${draft.work.action.tool} now enforces version ${listed?.version ?? 'none'}. Review the action and approve it again.`,
      );
    }
    return listed;
  });
}

/** A Schedule of the hosted Agent, or the refusal a missing one gets. */
function ownSchedule(store: Store, agentName: string, scheduleId: string) {
  return Effect.gen(function* () {
    const found = Option.getOrUndefined(yield* store.schedule(scheduleId));
    if (found === undefined || found.agentName !== agentName || found.status === 'deleted') {
      return yield* new CommandRejected({
        rule: 'ScheduleNotFound',
        message: 'This Schedule was deleted. Go back to Schedules.',
      });
    }
    return found;
  });
}

/**
 * Makes one change the owner asked for in the UI and answers with the
 * Schedule as it now is, 409 with the sentence that refuses it, or 400 for a
 * request that is no change.
 */
export function respondToScheduleChange(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const change = decodeChange(yield* Effect.promise(() => request.json().catch(() => null)));
    if (Option.isNone(change)) {
      return Response.json({ error: 'Choose a valid Schedule change.' }, { status: 400 });
    }
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreFor(config);
    const store = Context.get(storeContext, ThreadStore);
    const id = yield* store.hostedId;
    if (Option.isNone(id)) {
      return Response.json({ error: 'The Agent has no settings.' }, { status: 500 });
    }
    const agentName = id.value;
    const catalog = yield* scheduleCatalog(connectionsFor(config));
    const inStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore>) =>
      Effect.provideContext(effect, storeContext);
    const value = change.value;
    let changed: ScheduleRecord | undefined;
    switch (value.action) {
      case 'create': {
        const approval = yield* approvalOf(value.draft, catalog);
        const threadId =
          value.destination.kind === 'dedicated' ? randomUUID() : value.destination.threadId;
        changed = yield* inStore(
          createManagedSchedule({
            scheduleId: randomUUID(),
            agentName,
            definition: {
              ...definitionOf(value.draft, threadId),
              destination: { kind: value.destination.kind, threadId },
            },
            approval,
          }),
        );
        break;
      }
      case 'edit': {
        const before = yield* ownSchedule(store, agentName, value.scheduleId);
        changed = yield* inStore(
          editManagedSchedule({
            scheduleId: value.scheduleId,
            definition: definitionOf(value.draft, value.destination),
            approval: yield* approvalOf(value.draft, catalog, before.approval),
            revision: value.revision,
          }),
        );
        break;
      }
      case 'pause':
        yield* ownSchedule(store, agentName, value.scheduleId);
        changed = yield* inStore(pauseSchedule(value.scheduleId));
        break;
      case 'resume':
        yield* ownSchedule(store, agentName, value.scheduleId);
        changed = yield* inStore(resumeSchedule(value.scheduleId));
        break;
      case 'delete':
        yield* ownSchedule(store, agentName, value.scheduleId);
        yield* inStore(deleteSchedule(value.scheduleId));
        return Response.json({ deleted: value.scheduleId });
    }
    const threads = yield* threadTitles(store, agentName);
    return Response.json({
      schedule: scheduleView(changed, {
        now: yield* Clock.currentTimeMillis,
        titles: new Map(threads.map(({ threadId, title }) => [threadId, title])),
        waiting: 0,
      }),
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        Response.json(
          { error: error.message },
          { status: error._tag === 'CommandRejected' ? 409 : 500 },
        ),
      ),
    ),
  );
}
