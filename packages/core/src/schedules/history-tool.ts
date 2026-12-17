import { Effect, Option, Schema } from 'effect';
import { cutTo, limitOf, shownText, skipOf } from '../history-tools/text.ts';
import type { ThreadStore } from '../thread-store/store.ts';
import { approvalArgument, defineTool, ToolError } from '../tools.ts';
import type { OdinTool } from '../tools.ts';
import type { ExecutionRecord } from './decide.ts';

// A Schedule's private execution history, read on demand (ADR-0012). The
// owner's chat reads any Schedule of its Agent. A scheduled execution reads
// only its own Schedule's, and only when the owner granted it. Neither ever
// reads another Schedule's records, by execution id or otherwise.

/** What reading private execution history takes from the Thread store. */
export type ScheduleHistoryStore = Pick<
  typeof ThreadStore.Service,
  | 'schedule'
  | 'execution'
  | 'executions'
  | 'skippedFirings'
  | 'runToolCalls'
  | 'threadMessages'
  | 'approvals'
>;

/** Whose records the tool may read: an Agent's Schedules from owner chat, or one Schedule's own. */
export type HistoryScope =
  | { readonly kind: 'owner'; readonly agentName: string }
  | { readonly kind: 'schedule'; readonly scheduleId: string };

export const scheduleHistoryName = 'schedule_history';

/** The most executions one page lists. */
const maxExecutions = 20;
/** The most characters of one result or report a detail shows. */
const maxDetailCharacters = 1500;

const summaryOf = (execution: ExecutionRecord) => ({
  executionId: execution.id,
  dueAt: execution.dueAt,
  startedAt: execution.startedAt,
  endedAt: execution.endedAt,
  deliveredAt: execution.deliveredAt,
  destination: execution.destination,
  catchUp: execution.catchUp,
  outcome: execution.outcome ?? 'running or waiting',
  report:
    execution.report === null
      ? null
      : shownText({ text: execution.report.text, by: 'schedule', cap: 400 }).text,
});

/** One execution in full: its calls with their decisions and results, the Agent's replies and Approvals. */
function detailOf(store: ScheduleHistoryStore, execution: ExecutionRecord) {
  return Effect.gen(function* () {
    const calls = yield* store.runToolCalls(execution.id);
    const messages = yield* store.threadMessages(execution.id);
    const approvals = yield* store.approvals(execution.id);
    return {
      ...summaryOf(execution),
      toolCalls: calls.map((call) => ({
        name: call.name,
        arguments: cutTo(call.arguments, maxDetailCharacters),
        decision: call.decision,
        judge: call.verdict,
        advanceApproval: call.advanceApproval !== null,
        outcome: call.outcome ?? 'open',
        durationMs: call.durationMs,
        nothingToReport: call.nothingToReport,
        result:
          call.content === null
            ? null
            : shownText({ text: call.content, by: 'tool', cap: maxDetailCharacters }).text,
      })),
      replies: messages.flatMap((message) =>
        message.role === 'assistant' && message.text !== ''
          ? [cutTo(message.text, maxDetailCharacters)]
          : [],
      ),
      approvals: approvals.map((approval) => ({
        toolName: approval.toolName,
        request: approval.text.request,
        state: approval.state.kind === 'answered' ? approval.state.answer : approval.state.kind,
      })),
    };
  });
}

const page = {
  executionId: Schema.optionalKey(
    Schema.String.annotate({ description: 'One execution to read in full. Omit to list them.' }),
  ),
  limit: Schema.optionalKey(Schema.Number),
  skip: Schema.optionalKey(Schema.Number),
};

/**
 * The read tool for private execution history within `scope`. It lists a
 * Schedule's executions newest first, with skipped firings, or reads one
 * execution in full. An execution of another Schedule reads as not found.
 */
export function scheduleHistoryTool(store: ScheduleHistoryStore, scope: HistoryScope): OdinTool {
  const read = (
    scheduleId: string,
    input: { readonly executionId?: string; readonly limit?: number; readonly skip?: number },
  ) =>
    Effect.gen(function* () {
      if (input.executionId !== undefined) {
        const found = Option.getOrUndefined(yield* store.execution(input.executionId));
        if (found?.scheduleId !== scheduleId) {
          return yield* new ToolError({
            message: `No execution of this Schedule has the id “${input.executionId}”.`,
          });
        }
        return yield* detailOf(store, found);
      }
      const limit = limitOf(input.limit, maxExecutions);
      const skip = skipOf(input.skip);
      const listed = yield* store.executions({ scheduleId, limit: limit + 1, skip });
      return {
        scheduleId,
        executions: listed.slice(0, limit).map(summaryOf),
        skippedFirings: skip === 0 ? yield* store.skippedFirings(scheduleId, maxExecutions) : [],
        ...(listed.length > limit && { nextSkip: skip + limit }),
      };
    }).pipe(
      Effect.catchTag('StoreError', (error) =>
        Effect.fail(new ToolError({ message: error.message })),
      ),
    );
  if (scope.kind === 'schedule') {
    return defineTool({
      name: scheduleHistoryName,
      description:
        'Read the private history of this Schedule’s own earlier executions: when each was due, ran and was delivered, how it ended, and, for one execution, its tool calls and results.',
      toolClass: 'read',
      input: Schema.Struct(page),
      run: (input) => read(scope.scheduleId, input),
      approval: () => ({
        request: 'Read this Schedule’s execution history?',
        approve: 'Read it',
        deny: 'Don’t read it',
      }),
    });
  }
  return defineTool({
    name: scheduleHistoryName,
    description:
      'Read the private execution history of one of your Schedules for debugging: when each execution was due, ran and was delivered, how it ended, skipped firings, and, for one execution, its tool calls, Policy decisions, results and Approvals.',
    toolClass: 'read',
    input: Schema.Struct({ scheduleId: Schema.String, ...page }),
    run: ({ scheduleId, ...input }) =>
      Effect.gen(function* () {
        const schedule = Option.getOrUndefined(yield* store.schedule(scheduleId));
        if (schedule?.agentName !== scope.agentName) {
          return yield* new ToolError({ message: `No Schedule has the id “${scheduleId}”.` });
        }
        return yield* read(scheduleId, input);
      }).pipe(
        Effect.catchTag('StoreError', (error) =>
          Effect.fail(new ToolError({ message: error.message })),
        ),
      ),
    approval: ({ scheduleId }) => ({
      request: `Read the execution history of the Schedule ${approvalArgument(scheduleId)}?`,
      approve: 'Read it',
      deny: 'Don’t read it',
    }),
  });
}
