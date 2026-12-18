// Threads with a history, and a way to call a tool as the model does, for the
// tests of the history tools. No test runner imports here.
import { Effect, Schema } from 'effect';
import { defaultPolicy } from '../../src/policy.ts';
import type { OdinTool } from '../../src/tools.ts';
import type { Command } from '../../src/thread-store/decider.ts';
import { ThreadStore } from '../../src/thread-store/store.ts';
import { agent, inForce, owner } from './store-commands.ts';

/** A second Agent, whose Threads the first Agent's tools must never reach. */
export const otherAgent = { ...agent, name: 'Heimdall' };

/** One chat turn: the owner says `said` and the Agent replies `replied`, ending the Run. */
export function turn({
  thread,
  n,
  said,
  replied,
  agentName = agent.name,
  toolCalls = [],
}: {
  readonly thread: string;
  readonly n: number;
  readonly said: string;
  readonly replied: string;
  readonly agentName?: string;
  readonly toolCalls?: ReadonlyArray<{ id: string; name: string; arguments: string }>;
}): ReadonlyArray<Command> {
  const run = `${thread}-r${n}`;
  return [
    ...(n === 1 ? [{ _tag: 'OpenThread', threadId: thread, agentName } as const] : []),
    {
      _tag: 'ReceiveInput',
      threadId: thread,
      inputId: `${thread}-i${n}`,
      principal: owner,
      input: { kind: 'chat', text: said },
    },
    { _tag: 'StartRun', threadId: thread, runId: run, inputId: `${thread}-i${n}`, inForce },
    {
      _tag: 'RecordAssistantMessage',
      runId: run,
      step: 1,
      modelCallId: `${run}-c1`,
      messageId: `${run}-m1`,
      text: replied,
      toolCalls,
    },
    // Only a call the Policy allowed starts (ADR-0003).
    ...(toolCalls.length > 0
      ? [
          {
            _tag: 'RecordPolicyTable',
            tableId: defaultPolicy.id,
            table: defaultPolicy.table,
            source: 'file',
          } as const,
        ]
      : []),
    ...toolCalls.flatMap(({ id }, index) => [
      {
        _tag: 'DecideToolCall',
        runId: run,
        toolCallId: id,
        toolClass: 'read',
        principal: owner,
        outcome: 'allow',
        rule: { source: 'default', row: 'owner-read' },
        tableId: defaultPolicy.id,
        raisedForUnreadableRule: false,
      } as const,
      {
        _tag: 'StartToolCall',
        runId: run,
        step: 2 + index * 2,
        toolCallId: id,
        toolClass: 'read',
        principal: owner,
      } as const,
      {
        _tag: 'EndToolCall',
        runId: run,
        step: 3 + index * 2,
        toolCallId: id,
        outcome: 'returned',
        content: '{}',
        durationMs: 1,
      } as const,
    ]),
    { _tag: 'CompleteRun', runId: run },
  ];
}

/** Records the turns, after configuring both Agents. */
export function record(...turns: ReadonlyArray<ReadonlyArray<Command>>) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.execute({ _tag: 'ConfigureAgent', agent: otherAgent });
    for (const commands of turns) {
      yield* store.executeAll(commands);
    }
    return store;
  });
}

/**
 * Calls the tool named `name` with `args` as a model would, and reads the JSON
 * it returns, which is what the loop records as the model's tool message, as
 * `output`.
 */
export function call<S extends Schema.Constraint>(
  tools: ReadonlyArray<OdinTool>,
  name: string,
  args: unknown,
  output: S,
) {
  return Effect.gen(function* () {
    const tool = tools.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      return yield* Effect.die(new Error(`No tool named ${name}`));
    }
    const prepared = yield* tool.prepare(JSON.stringify(args));
    const result = yield* prepared.run;
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(output))(JSON.stringify(result));
  });
}

const optionalSkip = { nextSkip: Schema.optionalKey(Schema.Number) };

/** What Search history returns. */
export const Passages = Schema.Struct({
  passages: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      threadTitle: Schema.String,
      at: Schema.String,
      by: Schema.String,
      text: Schema.String,
    }),
  ),
  ...optionalSkip,
});

/** What Read a Thread returns. */
export const ThreadPage = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  ownerTitled: Schema.Boolean,
  ownerFiled: Schema.Boolean,
  total: Schema.Number,
  entries: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      by: Schema.String,
      text: Schema.String,
      toolCalls: Schema.optionalKey(
        Schema.Array(Schema.Struct({ name: Schema.String, outcome: Schema.String })),
      ),
    }),
  ),
  ...optionalSkip,
});

/** What List Threads returns. */
export const ThreadList = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      title: Schema.String,
      topic: Schema.NullOr(Schema.String),
      ownerTitled: Schema.Boolean,
      ownerFiled: Schema.Boolean,
      pinned: Schema.Boolean,
      settled: Schema.Boolean,
      latestActivity: Schema.String,
      latestRun: Schema.NullOr(Schema.String),
    }),
  ),
  ...optionalSkip,
});
