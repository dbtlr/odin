// The scheduler as the Schedule tests drive it: a disposable store, a
// controlled clock, recorded Model calls from a scripted model, and tools
// that count what they did. No test runner imports here.
import { Effect, Schema } from 'effect';
import { TestClock } from 'effect/testing';
import type { Judge } from '../../src/judge.ts';
import { defaultPolicy } from '../../src/policy.ts';
import type { PolicyInForce } from '../../src/policy.ts';
import { startRun } from '../../src/run.ts';
import type { DrivenExecutions, LiveRuns } from '../../src/schedules/scheduler.ts';
import { makeScheduler } from '../../src/schedules/scheduler.ts';
import type { MemoryProvider } from '../../src/memory/markdown.ts';
import { ThreadStore } from '../../src/thread-store/store.ts';
import { defineTool, ToolError, ToolOutput } from '../../src/tools.ts';
import type { OdinTool, ToolClass } from '../../src/tools.ts';
import { scriptedCompletions } from './chat-completions.ts';
import type { ScriptedReply } from './chat-completions.ts';
import { agent, inForce, modelSelection } from './store-commands.ts';
import { recordPolicy } from './test-tools.ts';

/** The ids the scheduler gives executions in a test: `x1`, `x2`, and so on. */
export function executionIds(): () => string {
  let made = 0;
  return () => {
    made += 1;
    return `x${made}`;
  };
}

/**
 * A scheduler for the hosted Agent `Odin` with `tools` available to grant
 * or invoke. With `replies`, a scripted model answers each Model call in
 * turn; with none, no model is available at all.
 */
export function testScheduler({
  tools = [],
  replies,
  policy = defaultPolicy,
  judge,
  memory,
  newId = executionIds(),
  liveRuns,
  driving,
}: {
  readonly tools?: ReadonlyArray<OdinTool>;
  readonly replies?: ReadonlyArray<ScriptedReply>;
  readonly policy?: PolicyInForce;
  readonly judge?: Judge;
  readonly memory?: Pick<MemoryProvider<never>, 'recall' | 'tools'>;
  readonly newId?: () => string;
  readonly liveRuns?: LiveRuns;
  readonly driving?: DrivenExecutions;
} = {}) {
  const model = replies === undefined ? undefined : scriptedCompletions(replies);
  const scheduler = makeScheduler({
    ...(judge !== undefined && { judge }),
    ...(memory !== undefined && { memory }),
    ...(liveRuns !== undefined && { liveRuns }),
    model: Effect.succeed(
      model === undefined
        ? undefined
        : {
            model: modelSelection,
            instructions: agent.instructions,
            chunks: ({ wrapFetch, messages, tools: offered, instructions, threadId, runId }) =>
              startRun({
                agent: { ...agent, instructions },
                adapter: model.adapter,
                messages,
                threadId,
                runId,
                tools: offered,
                wrapFetch: model.wrapFetch(wrapFetch),
              }),
          },
    ),
    tools: Effect.succeed(tools),
    inForce: Effect.succeed(inForce),
    newId,
    ...(driving !== undefined && { driving }),
  });
  // The scheduler's Runs decide under the store's table, recorded before it claims.
  const withPolicy = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.andThen(recordPolicy(policy), effect);
  return {
    scheduler: {
      ...scheduler,
      claim: (agentName: string) => withPolicy(scheduler.claim(agentName)),
      tick: (agentName: string) => withPolicy(scheduler.tick(agentName)),
    },
    model,
  };
}

/** Runs `program` on the store at the time `iso`, with the clock under the test's control. */
export function at<A, E>(iso: string, program: Effect.Effect<A, E, ThreadStore>) {
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(iso));
    return yield* program;
  }).pipe(Effect.provide(TestClock.layer()));
}

/** Moves the controlled clock to `iso`. */
export const setTime = (iso: string) => TestClock.setTime(Date.parse(iso));

/**
 * A tool that records each call and answers with `answer` of its arguments:
 * text, a `ToolOutput`, or a failure when `answer` throws.
 */
export function countingTool(
  name: string,
  toolClass: ToolClass,
  answer: (args: Readonly<Record<string, Schema.Json>>) => string | ToolOutput = () => 'done',
) {
  const calls: Array<Readonly<Record<string, Schema.Json>>> = [];
  const tool = defineTool({
    name,
    description: `The ${name} test tool.`,
    toolClass,
    input: Schema.Record(Schema.String, Schema.Json),
    run: (args) =>
      Effect.try({
        try: () => {
          calls.push(args);
          return answer(args);
        },
        catch: (error) => new ToolError({ message: String(error) }),
      }),
    approval: () => ({ request: `Run ${name}?`, approve: 'Run it', deny: 'Don’t run it' }),
  });
  return { tool, calls };
}

/** A quiet result: the tool says it has nothing to report. */
export const quiet = (text: string) => new ToolOutput({ text, nothingToReport: true });

/** Reads what a test checks after a firing: an execution, its destination's messages and filing. */
export function readBack(executionId: string, threadId: string) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    return {
      execution: yield* store.execution(executionId),
      messages: yield* store.threadMessages(threadId),
      reports: (yield* store.threadMessages(threadId)).filter(({ role }) => role === 'report'),
    };
  });
}
