// Run by tests/recovery.test.ts in a child process: starts Run r1 on Thread t1
// in the Thread store at argv[2], records it through recordRun, prints
// "streaming" once the Run reaches the point that argv[3] names, and then
// waits for the parent to kill the process. The points:
//
// - reply (the default): a partial reply is in flight.
// - read-tool: the read tool lookup_word is running.
// - write-tool: the consequential tool send_note is running.
// - after-result: lookup_word returned, and the next Model call's partial reply is in flight.
//
// With a Policy that pins send_note to ask the owner (docs/thread-store.md,
// "Waiting for the owner"):
//
// - asked: the reply asked about send_note and called lookup_word, which is
//   running, so the Run is not yet waiting.
// - parked: the Run waits for the owner's answer.
// - answered: the owner approved send_note, and the call has not started.
// - approved-running: the approved send_note is running.
// - approved-result: send_note returned, and the next Model call's partial reply is in flight.
//
// With the default Policy, which has a Judge review send_note (docs/thread-store.md, "The Judge"):
//
// - judging: the Judge's request is out, and its answer never comes.
// - judged-running: the Judge let send_note run, and it is running.
//
// With a reply that calls send_note twice, so the Judge reviews the calls one
// after the other:
//
// - judging-first-of-two: the Judge's request on the first call is out.
//
// These two start no Run: they recover what an earlier process left and continue Run r1.
//
// - recovered-judging-second: the Judge answered argv[4] (ask or run) on the first
//   call, and its request on the second is out.
// - recovered-judging: the Judge's first request of this process is out.
import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { Effect, Option, Stream } from 'effect';
import { startRun } from '../../src/run.ts';
import { threadModelMessages } from '../../src/thread-store/model-messages.ts';
import { answerApproval } from '../../src/thread-store/approvals.ts';
import { recordRun } from '../../src/thread-store/record-run.ts';
import { recoverRuns } from '../../src/thread-store/recovery.ts';
import type { Judge } from '../../src/judge.ts';
import { ThreadStore, threadStoreLayer } from '../../src/thread-store/store.ts';
import { defaultPolicy } from '../../src/policy.ts';
import { toolRegistry } from '../../src/tools.ts';
import { scriptedCompletions } from './chat-completions.ts';
import type { ScriptedReply } from './chat-completions.ts';
import { judgeAnswer, standInJudge } from './stand-in-judge.ts';
import { agent, inForce, modelSelection, openTurn, owner } from './store-commands.ts';
import {
  allowConsequential,
  asksForNotes,
  lookupWord,
  sendNote,
  toolCallIds,
  underPolicy,
} from './test-tools.ts';

const [file, point = 'reply', firstVerdict = 'ask'] = process.argv.slice(2);
if (file === undefined) {
  throw new Error('Name the Thread store file.');
}

// Stream.never holds no timer, so this keeps the process alive until it is killed.
setInterval(() => {}, 60_000);

const streaming = Effect.sync(() => process.stdout.write('streaming\n'));

const partialReply: ReadonlyArray<StreamChunk> = [
  { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_START, messageId: 'm1', role: 'assistant', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm1', delta: 'An unfinished', timestamp: 0 },
];

/** The Run of `point`: its tools, the model's script, and when the Run has reached the point. */
function scenario() {
  switch (point) {
    case 'read-tool':
      return {
        tools: [lookupWord(() => streaming.pipe(Effect.andThen(Effect.never)))],
        replies: [
          { toolCalls: [{ id: 'call-1', name: 'lookup_word', arguments: '{"word":"Run"}' }] },
        ],
        reached: () => false,
      };
    case 'write-tool':
      return {
        tools: [sendNote(() => streaming.pipe(Effect.andThen(Effect.never)))],
        replies: [{ toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{"note":"hi"}' }] }],
        reached: () => false,
      };
    case 'after-result':
      return {
        tools: [lookupWord((word) => Effect.succeed({ word, found: true }))],
        replies: [
          { toolCalls: [{ id: 'call-1', name: 'lookup_word', arguments: '{"word":"Run"}' }] },
          { text: 'A Run is', hang: true },
        ],
        reached: (chunk: StreamChunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT,
      };
    default:
      return undefined;
  }
}

const hang = streaming.pipe(Effect.andThen(Effect.never));

/** send_note's work when it returns at once. */
const sent = () => Effect.succeed({ sent: true });

/**
 * The Run of an Approval point: the tools and the model's script of the turn
 * that asks, and, for a point after the answer, the tools and script of the
 * continuation.
 */
function approvalScenario() {
  const ask = { toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{"note":"hi"}' }] };
  switch (point) {
    case 'asked':
      return {
        tools: [sendNote(sent), lookupWord(() => hang)],
        replies: [
          {
            toolCalls: [
              ...ask.toolCalls,
              { id: 'call-2', name: 'lookup_word', arguments: '{"word":"Run"}' },
            ],
          },
        ],
      };
    case 'parked':
      return { tools: [sendNote(sent)], replies: [ask], parked: hang };
    case 'answered':
      return { tools: [sendNote(sent)], replies: [ask], answered: hang };
    case 'approved-running':
      return {
        tools: [sendNote(() => hang)],
        replies: [ask],
        continuation: { replies: [], reached: () => false },
      };
    case 'approved-result':
      return {
        tools: [sendNote(sent)],
        replies: [ask],
        continuation: {
          replies: [{ text: 'Sent', hang: true }],
          reached: (chunk: StreamChunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT,
        },
      };
    default:
      return undefined;
  }
}

/** A reply that calls send_note once for each of `notes`. */
const noteCalls = (...notes: ReadonlyArray<string>) => ({
  toolCalls: notes.map((note, index) => ({
    id: `call-${index + 1}`,
    name: 'send_note',
    arguments: JSON.stringify({ note }),
  })),
});

/** A Judge whose request number `held` gets no whole answer, after `answers`. */
function heldJudge(held: number, answers: ReadonlyArray<ScriptedReply> = []): Judge {
  let requests = 0;
  return standInJudge([...answers, { text: '{"verdict":', hang: true }], {
    timeoutMs: 60_000,
    onRequest: () => {
      requests += 1;
      if (requests === held) {
        process.stdout.write('streaming\n');
      }
    },
  }).judge;
}

/** The Run of a Judge point: send_note, reviewed under the default Policy, and its Judge. */
function judgeScenario() {
  switch (point) {
    case 'judging':
      return { tools: [sendNote(sent)], replies: [noteCalls('hi')], judge: heldJudge(1) };
    case 'judging-first-of-two':
      return { tools: [sendNote(sent)], replies: [noteCalls('hi', 'bye')], judge: heldJudge(1) };
    case 'judged-running':
      return {
        tools: [sendNote(() => hang)],
        replies: [noteCalls('hi')],
        judge: standInJudge([judgeAnswer('run', 'The owner asked for it.')]).judge,
      };
    default:
      return undefined;
  }
}

/** The Judge of a point that recovers and continues Run r1. */
function recoveredJudge(): Judge | undefined {
  switch (point) {
    case 'recovered-judging-second':
      return heldJudge(2, [judgeAnswer(firstVerdict, 'The owner asked for it.')]);
    case 'recovered-judging':
      return heldJudge(1);
    default:
      return undefined;
  }
}

/** Records Run r1 through the tool loop under the default Policy, with `judge` reviewing. */
function judgedLoop({
  tools,
  replies,
  judge,
  step = 1,
}: {
  readonly tools: ReturnType<typeof toolRegistry>;
  readonly replies: ReadonlyArray<ScriptedReply>;
  readonly judge: Judge;
  readonly step?: number;
}) {
  const model = scriptedCompletions(replies);
  return underPolicy(
    defaultPolicy,
    recordRun({
      runId: 'r1',
      threadId: 't1',
      step,
      model: modelSelection,
      tools,
      judge,
      newToolCallId: toolCallIds(),
      newApprovalId: () => 'approval-1',
      chunks: (wrapFetch) =>
        Stream.unwrap(
          Effect.map(threadModelMessages('t1'), (messages) =>
            startRun({
              agent,
              adapter: model.adapter,
              messages,
              threadId: 't1',
              runId: 'r1',
              tools,
              wrapFetch: model.wrapFetch(wrapFetch),
            }),
          ),
        ),
    }),
  ).pipe(Stream.runDrain);
}

/** Records Run r1 through the tool loop from `step`, the model answering `replies`. */
function loop({
  tools,
  replies,
  step = 1,
  policy,
  newToolCallId,
}: {
  readonly tools: ReturnType<typeof toolRegistry>;
  readonly replies: ReadonlyArray<ScriptedReply>;
  readonly step?: number;
  readonly policy: typeof allowConsequential;
  readonly newToolCallId?: () => string;
}) {
  const model = scriptedCompletions(replies);
  return underPolicy(
    policy,
    recordRun({
      runId: 'r1',
      threadId: 't1',
      step,
      model: modelSelection,
      tools,
      newToolCallId,
      newApprovalId: () => 'approval-1',
      chunks: (wrapFetch) =>
        Stream.unwrap(
          Effect.map(threadModelMessages('t1'), (messages) =>
            startRun({
              agent,
              adapter: model.adapter,
              messages,
              threadId: 't1',
              runId: 'r1',
              tools,
              wrapFetch: model.wrapFetch(wrapFetch),
            }),
          ),
        ),
    }),
  );
}

/** Runs an Approval point's scenario until it reaches the point. */
const approvalProgram = (run: NonNullable<ReturnType<typeof approvalScenario>>) =>
  Effect.gen(function* () {
    const tools = toolRegistry(run.tools);
    yield* Stream.runDrain(
      loop({ tools, replies: run.replies, policy: asksForNotes, newToolCallId: toolCallIds() }),
    );
    if (run.parked !== undefined) {
      return yield* run.parked;
    }
    const continued = yield* answerApproval({
      approvalId: 'approval-1',
      answer: 'approved',
      principal: owner,
      inForce,
      newLiveOutputId: () => 'o2',
    });
    if (run.answered !== undefined) {
      return yield* run.answered;
    }
    const { continuation } = run;
    if (continuation === undefined) {
      return;
    }
    yield* loop({
      tools,
      replies: continuation.replies,
      step: Option.getOrThrow(continued).step + 1,
      policy: asksForNotes,
    }).pipe(
      Stream.tap((chunk) => (continuation.reached(chunk) ? streaming : Effect.void)),
      Stream.runDrain,
    );
  });

const program = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const recovered = recoveredJudge();
  if (recovered !== undefined) {
    const [continued] = yield* recoverRuns({
      agent,
      inForce,
      newLiveOutputId: () => `o-${process.pid}`,
      ownRuns: new Set(),
    });
    if (continued === undefined) {
      return yield* Effect.die(new Error('Recovery continued no Run.'));
    }
    return yield* judgedLoop({
      tools: toolRegistry([sendNote(sent)]),
      replies: [],
      judge: recovered,
      step: continued.step + 1,
    });
  }
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.executeAll(openTurn);
  const asking = approvalScenario();
  if (asking !== undefined) {
    return yield* approvalProgram(asking);
  }
  const judging = judgeScenario();
  if (judging !== undefined) {
    return yield* judgedLoop({ ...judging, tools: toolRegistry(judging.tools) });
  }
  const run = scenario();
  if (run === undefined) {
    return yield* recordRun({
      runId: 'r1',
      threadId: 't1',
      model: modelSelection,
      chunks: () => Stream.concat(Stream.fromIterable(partialReply), Stream.never),
    }).pipe(
      Stream.tap((chunk) =>
        chunk.type === EventType.TEXT_MESSAGE_CONTENT ? streaming : Effect.void,
      ),
      Stream.runDrain,
    );
  }
  const tools = toolRegistry(run.tools);
  const model = scriptedCompletions(run.replies);
  yield* underPolicy(
    allowConsequential,
    recordRun({
      runId: 'r1',
      threadId: 't1',
      model: modelSelection,
      tools,
      newToolCallId: toolCallIds(),
      chunks: (wrapFetch) =>
        Stream.unwrap(
          Effect.map(threadModelMessages('t1'), (messages) =>
            startRun({
              agent,
              adapter: model.adapter,
              messages,
              threadId: 't1',
              runId: 'r1',
              tools,
              wrapFetch: model.wrapFetch(wrapFetch),
            }),
          ),
        ),
    }),
  ).pipe(
    Stream.tap((chunk) => (run.reached(chunk) ? streaming : Effect.void)),
    Stream.runDrain,
  );
});

await Effect.runPromise(program.pipe(Effect.provide(threadStoreLayer({ file }))));
