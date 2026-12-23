import { StoreError, ThreadStore, savePolicy } from '@odin/core';
import type { JudgeVerdictEntry, OdinTool, PolicyTable, RecordedPolicyTable } from '@odin/core';
import { Context, Effect, Option, Schema } from 'effect';
import { PolicySave } from '../policy-api.ts';
import type { PolicyEntry, PolicyView, Verdict } from '../policy-api.ts';
import { policyTools, threadStoreFor } from './chat.ts';
import { loadConfig } from './config.ts';

// The owner's Policy over HTTP (docs/thread-store.md, "Editing the Policy").
// A save replaces the whole list of rules, from the revision the page loaded.

type Store = typeof ThreadStore.Service;
type Selectors = Pick<PolicyTable['rules'][number], 'principal' | 'tool'>;

const decodeSave = Schema.decodeUnknownOption(PolicySave);
const noStore = { 'Cache-Control': 'no-store' };

/** A rule's columns as the configuration file writes them; a column that matches anything is left out. */
function fileColumns({ principal, tool }: Selectors) {
  return {
    ...(principal.match === 'kind' && { principal: principal.kind }),
    ...(principal.match === 'named' && {
      principal:
        principal.kind === 'caller'
          ? { caller: principal.name }
          : principal.kind === 'schedule'
            ? { schedule: principal.name }
            : { trigger: principal.name },
    }),
    ...(tool.match === 'named' && { tool: tool.name }),
    ...(tool.match === 'class' && { toolClass: tool.toolClass }),
  };
}

/** The table's rules in list order: each readable one in the file's format, each unreadable one as written. */
export function entriesOf(table: PolicyTable): ReadonlyArray<PolicyEntry> {
  const readable = table.rules.map((rule) => ({
    rule: rule.rule,
    ...fileColumns(rule),
    ...(rule.workspace !== null && { workspace: rule.workspace }),
    outcome: rule.outcome,
  }));
  // A problem of the whole section comes first: it has no place in the list.
  return [...readable, ...table.unreadable].sort((a, b) => (a.rule ?? 0) - (b.rule ?? 0));
}

function viewOf(
  recorded: RecordedPolicyTable,
  tools: ReadonlyArray<OdinTool>,
  { schedules, callers }: Pick<PolicyView, 'schedules' | 'callers'>,
): PolicyView {
  return {
    revision: recorded.tableId,
    source: recorded.source,
    recordedAt: recorded.recordedAt,
    rules: entriesOf(recorded.table),
    defaults: recorded.table.defaults.map((row) => ({
      row: row.row,
      ...fileColumns(row),
      outcome: row.outcome,
    })),
    tools: tools.map(({ name, toolClass, connection }) => ({
      name,
      toolClass,
      ...(connection !== undefined && { connection }),
    })),
    schedules,
    callers,
  };
}

function hostedAgent(store: Store) {
  return Effect.flatMap(store.hostedId, (id) =>
    Option.match(id, {
      onNone: () => Effect.fail(new StoreError({ message: 'The Agent has no settings.' })),
      onSome: Effect.succeed,
    }),
  );
}

function currentView(store: Store, tools: ReadonlyArray<OdinTool>) {
  return Effect.gen(function* () {
    const agentName = yield* hostedAgent(store);
    const recorded = yield* store.policyTable;
    if (Option.isNone(recorded)) {
      return yield* new StoreError({ message: 'Thread store: no Policy table is recorded.' });
    }
    const schedules = (yield* store.schedules(agentName)).map(({ id, definition }) => ({
      id,
      name: definition.name,
    }));
    const callers = (yield* store.callers).map(({ name }) => name);
    return viewOf(recorded.value, tools, { schedules, callers });
  });
}

/**
 * `GET /api/policy` answers the table in force with the tools and Schedules a
 * rule can name. With `request`, `POST /api/policy` saves the rules it sends
 * first: 409 when the revision is stale, 400 naming a rule it cannot read.
 */
export function respondToPolicy(request?: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const config = yield* loadConfig;
    const storeContext = yield* threadStoreFor(config);
    const store = Context.get(storeContext, ThreadStore);
    if (request) {
      const body = decodeSave(yield* Effect.promise(() => request.json().catch(() => null)));
      if (Option.isNone(body)) {
        return Response.json(
          { error: 'Send the revision you loaded and the list of rules.' },
          { status: 400 },
        );
      }
      yield* savePolicy(body.value).pipe(Effect.provideContext(storeContext));
    }
    const view = yield* currentView(store, yield* policyTools(config));
    return Response.json(view, { headers: noStore });
  }).pipe(
    Effect.catchTag('PolicySaveRefused', ({ refusal, message }) =>
      Effect.succeed(
        refusal.kind === 'stale'
          ? Response.json({ error: message }, { status: 409 })
          : Response.json({ error: message, rule: refusal.rule }, { status: 400 }),
      ),
    ),
    Effect.catch((error) =>
      Effect.succeed(Response.json({ error: error.message }, { status: 500 })),
    ),
  );
}

/** Where a verdict was made, named for the owner: the Thread's title, or the Schedule and its run's time. */
function verdictOf(
  entry: JudgeVerdictEntry,
  titles: ReadonlyMap<string, string>,
  place: { readonly scheduleName: string; readonly dueAt: string } | undefined,
): Verdict {
  const { at, tool, toolClass, verdict, reason, failure, principal } = entry;
  const common = { at, tool, toolClass, verdict, reason, failure, principal };
  if ('threadId' in entry) {
    return { ...common, threadId: entry.threadId, threadTitle: titles.get(entry.threadId) ?? '' };
  }
  return {
    ...common,
    scheduleId: entry.scheduleId,
    executionId: entry.executionId,
    scheduleName: place?.scheduleName ?? '',
    dueAt: place?.dueAt ?? entry.at,
  };
}

/** `GET /api/policy/verdicts`: the hosted Agent's 20 latest Judge verdicts, newest first. */
export function respondToVerdicts(): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const config = yield* loadConfig;
    const store = Context.get(yield* threadStoreFor(config), ThreadStore);
    const agentName = yield* hostedAgent(store);
    const entries = yield* store.judgeVerdicts({ agentName, limit: 20 });
    const view = yield* store.chatView(agentName);
    const titles = new Map(view.threads.map(({ threadId, title }) => [threadId, title]));
    const verdicts: Array<Verdict> = [];
    for (const entry of entries) {
      if ('threadId' in entry) {
        verdicts.push(verdictOf(entry, titles, undefined));
        continue;
      }
      const execution = Option.getOrUndefined(yield* store.execution(entry.executionId));
      const schedule = Option.getOrUndefined(yield* store.schedule(entry.scheduleId));
      verdicts.push(
        verdictOf(
          entry,
          titles,
          execution && {
            // A deleted Schedule's name lives on in the scope its execution ran with.
            scheduleName: schedule?.definition.name ?? execution.scope.definition.name,
            dueAt: execution.dueAt,
          },
        ),
      );
    }
    return Response.json({ verdicts }, { headers: noStore });
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(Response.json({ error: error.message }, { status: 500 })),
    ),
  );
}
