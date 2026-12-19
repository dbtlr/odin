import type { StreamChunk } from '@tanstack/ai';
import { Effect, Option, Schema, Stream } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import { filingTools } from '../src/filing-tools/index.ts';
import { defaultPolicy, policyInForce, readPolicy } from '../src/policy.ts';
import type { PolicyInForce } from '../src/policy.ts';
import { startRun } from '../src/run.ts';
import { answerApproval } from '../src/thread-store/approvals.ts';
import { toolCallRetired } from '../src/thread-store/decider.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { recordRun, runWaitingNotice } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { defineTool, toolRegistry } from '../src/tools.ts';
import type { ToolRegistry } from '../src/tools.ts';
import { agent, inForce, modelSelection, owner, tempStoreRunner, toolCallIds } from './fixtures.ts';
import { underPolicy } from './fixtures/test-tools.ts';
import { savePolicy } from '../src/thread-store/policy-in-force.ts';
import { requestOf, scriptedCompletions } from './fixtures/chat-completions.ts';
import type { ScriptedReply } from './fixtures/chat-completions.ts';

// A Run that waits for the owner: a call the Policy asks about
// records an Approval, the Run parks, and the owner's answer continues it.

const withStore = tempStoreRunner();

/** The table in force for a configuration whose policy section is `section`. */
const policyOf = (section: Schema.Json): PolicyInForce => policyInForce(readPolicy(section));

/** Pins `send_note` to ask the owner. */
const asksForNotes = policyOf({ rules: [{ tool: 'send_note', outcome: 'ask' }] });

/** A consequential tool that sends a note and records each note it sent. */
function noteTool() {
  const sent: Array<string> = [];
  const tool = defineTool({
    name: 'send_note',
    description: 'Send a note.',
    toolClass: 'consequential',
    input: Schema.Struct({ note: Schema.String }),
    run: ({ note }) =>
      Effect.sync(() => {
        sent.push(note);
        return { sent: note };
      }),
    approval: ({ note }) => ({
      request: `Send the note “${note}”?`,
      approve: 'Send it',
      deny: 'Don’t send it',
    }),
  });
  return { tools: toolRegistry([tool]), sent };
}

const noteCall = (id: string, note: string) => ({
  id,
  name: 'send_note',
  arguments: JSON.stringify({ note }),
});

/** Opens Thread t1 and starts Run r1 for the owner's Input i1. */
const openTurn = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.executeAll([
    { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' },
    {
      _tag: 'ReceiveInput',
      threadId: 't1',
      inputId: 'i1',
      principal: owner,
      input: { kind: 'chat', text: 'Send my notes.' },
    },
    { _tag: 'StartRun', threadId: 't1', runId: 'r1', inputId: 'i1', inForce },
  ]);
});

/**
 * Records Run r1 from `step` through the tool loop under `policy`, the model
 * answering `responses` in turn, and answers the chunks it streamed.
 */
function runLoop({
  responses,
  tools,
  policy,
  step = 1,
  newToolCallId = toolCallIds(),
}: {
  readonly responses: ReadonlyArray<ScriptedReply>;
  readonly tools: ToolRegistry;
  readonly policy: PolicyInForce;
  readonly step?: number;
  readonly newToolCallId?: () => string;
}) {
  let approvals = 0;
  const model = scriptedCompletions(responses);
  return underPolicy(
    policy,
    recordRun({
      runId: 'r1',
      threadId: 't1',
      step,
      model: modelSelection,
      tools,
      newToolCallId,
      newApprovalId: () => {
        approvals += 1;
        return `approval-${approvals}`;
      },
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
    Stream.runCollect,
    Effect.map((chunks): ReadonlyArray<StreamChunk> => [...chunks]),
  );
}

const log = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(store.events, (events) => events.map(({ event }) => event)),
);

const runStatus = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(
    store.run('r1'),
    Option.map(({ status }) => status),
  ),
);

test('a call the Policy asks about records an Approval with its tool’s text and rule, and the Run waits with a notice that is not an error', async () => {
  const { tools, sent } = noteTool();

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      const chunks = yield* runLoop({
        responses: [{ toolCalls: [noteCall('call-1', 'hi')] }],
        tools,
        policy: asksForNotes,
      });
      return { chunks, log: yield* log, status: yield* runStatus };
    }),
  );

  expect(sent).toEqual([]);
  expect(result.status).toEqual(Option.some('waiting'));
  const approval = result.log.find(({ _tag }) => _tag === 'ApprovalRequested');
  expect(approval).toEqual({
    _tag: 'ApprovalRequested',
    threadId: 't1',
    runId: 'r1',
    approvalId: expect.any(String),
    toolCallId: 'odin-call-1',
    toolName: 'send_note',
    text: { request: 'Send the note “hi”?', approve: 'Send it', deny: 'Don’t send it' },
    why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  });
  // The ask, then the wait. Nothing runs the call, and no result is recorded.
  expect(result.log.map(({ _tag }) => _tag).slice(-4)).toEqual([
    'AssistantMessageRecorded',
    'ToolCallDecided',
    'ApprovalRequested',
    'RunWaiting',
  ]);
  expect(result.log.some(({ _tag }) => _tag === 'ToolCallEnded' || _tag === 'RunFailed')).toBe(
    false,
  );
  // The live output ends with the waiting notice: no error, and no finish.
  expect(result.chunks.at(-1)).toMatchObject({
    type: 'CUSTOM',
    name: runWaitingNotice,
    value: {
      runId: 'r1',
      approvals: [approval?._tag === 'ApprovalRequested' && approval.approvalId],
    },
  });
  expect(result.chunks.some(({ type }) => type === 'RUN_ERROR')).toBe(false);
});

/**
 * Answers Approval `approvalId` as the owner and, when that continues Run r1,
 * runs the continuation under `policy` as the server does: from the step
 * after the answer, the model answering `responses`. Reports the continued
 * Run, or none when the Run still waits.
 */
function answer({
  approvalId,
  answer: given,
  tools,
  policy,
  responses = [{ text: 'Done.' }],
  liveOutputId = 'o2',
}: {
  readonly approvalId: string;
  readonly answer: 'approved' | 'declined';
  readonly tools: ToolRegistry;
  readonly policy: PolicyInForce;
  readonly responses?: ReadonlyArray<ScriptedReply>;
  readonly liveOutputId?: string;
}) {
  return Effect.gen(function* () {
    const continued = yield* answerApproval({
      approvalId,
      answer: given,
      principal: owner,
      inForce,
      newLiveOutputId: () => liveOutputId,
    });
    if (Option.isSome(continued)) {
      yield* runLoop({ responses, tools, policy, step: continued.value.step + 1 });
    }
    return continued;
  });
}

/** The request the Run's last Model call sent, as JSON. */
const lastRequest = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const calls = yield* store.modelCalls('r1');
  return requestOf(Option.getOrThrow(yield* store.contextRequest(calls.at(-1)!.id)));
});

/** Parks Run r1 on one Approval for the note "hi". */
const parkOnNote = (tools: ToolRegistry, policy: PolicyInForce = asksForNotes) =>
  runLoop({ responses: [{ toolCalls: [noteCall('call-1', 'hi')] }], tools, policy });

test('pinning while the Run waits keeps its Thread in the list after the answer', async () => {
  const { tools } = noteTool();
  const view = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* openTurn;
      yield* parkOnNote(tools);
      yield* store.execute({ _tag: 'SetThreadPin', agentId: 'Odin', threadId: 't1', pinned: true });
      yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: asksForNotes });
      return yield* store.chatView('Odin');
    }),
  );
  expect(view.threads[0]).toMatchObject({
    pinned: true,
    settledAt: null,
    latest: { status: 'completed' },
  });
});

test('an approved call runs exactly as approved, once, the Run continues under its own id, and the model is told when the answer came', async () => {
  const { tools, sent } = noteTool();

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      const continued = yield* answer({
        approvalId: 'approval-1',
        answer: 'approved',
        tools,
        policy: asksForNotes,
      });
      return {
        continued,
        log: yield* log,
        status: yield* runStatus,
        request: yield* lastRequest,
        run: yield* Effect.flatMap(ThreadStore, (store) => store.run('r1')),
      };
    }),
  );

  expect(sent).toEqual(['hi']);
  expect(result.status).toEqual(Option.some('completed'));
  const answered = result.log.find(({ _tag }) => _tag === 'ApprovalAnswered');
  expect(answered).toEqual({
    _tag: 'ApprovalAnswered',
    threadId: 't1',
    runId: 'r1',
    step: 2,
    approvalId: 'approval-1',
    toolCallId: 'odin-call-1',
    answer: 'approved',
    principal: owner,
    waitedMs: expect.any(Number),
  });
  // The answer continues the Run under its own id, with a new live output.
  expect(result.log.find(({ _tag }) => _tag === 'RunContinued')).toEqual({
    _tag: 'RunContinued',
    threadId: 't1',
    runId: 'r1',
    step: 2,
    liveOutputId: 'o2',
    inForce,
    cause: 'answer',
  });
  expect(result.run).toMatchObject({ value: { liveOutput: 'o2', continuedAtStep: null } });
  // Started once, after the answer, with the arguments the reply recorded.
  const started = result.log.filter(({ _tag }) => _tag === 'ToolCallStarted');
  expect(started).toMatchObject([
    { step: 3, toolCallId: 'odin-call-1', arguments: '{"note":"hi"}' },
  ]);
  const ended = result.log.find(({ _tag }) => _tag === 'ToolCallEnded');
  expect(ended).toMatchObject({ step: 4, outcome: 'returned' });
  // The result tells the model when the owner answered, then what the tool returned.
  const content = ended?._tag === 'ToolCallEnded' ? ended.content : '';
  expect(content).toMatch(
    /^The owner approved this tool call at \d{4}-\d\d-\d\dT[\d:.]+Z, less than a second after it was asked, and Odin ran it\.\n\{"sent":"hi"\}$/,
  );
  expect(result.request.messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'odin-call-1',
    content,
  });
  expect(result.log.slice(-2)).toEqual([
    { _tag: 'RunCompleted', threadId: 't1', runId: 'r1' },
    { _tag: 'ThreadSettled', threadId: 't1', runId: 'r1' },
  ]);
});

test('a declined call never reaches its implementation, and the model is told the owner declined it', async () => {
  const { tools, sent } = noteTool();

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      yield* answer({ approvalId: 'approval-1', answer: 'declined', tools, policy: asksForNotes });
      return { log: yield* log, status: yield* runStatus, request: yield* lastRequest };
    }),
  );

  expect(sent).toEqual([]);
  expect(result.log.some(({ _tag }) => _tag === 'ToolCallStarted')).toBe(false);
  const ended = result.log.find(({ _tag }) => _tag === 'ToolCallEnded');
  expect(ended).toMatchObject({ outcome: 'refused', durationMs: null });
  const content = ended?._tag === 'ToolCallEnded' ? ended.content : '';
  expect(content).toMatch(/^The owner declined this tool call at .+, so Odin did not run it\.$/);
  expect(result.request.messages.at(-1)).toMatchObject({ role: 'tool', content });
  expect(result.status).toEqual(Option.some('completed'));
});

/** Save once after the continued Run reads its table, before it can commit a start or refusal. */
function approveDuringSave(
  tools: ToolRegistry,
  policy: PolicyInForce,
  rules: ReadonlyArray<Schema.Json>,
) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy }).pipe(
      Effect.provideService(ThreadStore, {
        ...store,
        policyTable: store.policyTable.pipe(
          Effect.tap((read) => {
            if (Option.getOrThrow(read).tableId !== policy.id) {
              return Effect.void;
            }
            return savePolicy({ revision: policy.id, rules }).pipe(
              Effect.provideService(ThreadStore, store),
              Effect.orDie,
            );
          }),
        ),
      }),
    );
    const calls = yield* store.runToolCalls('r1');
    yield* store.rebuildProjections;
    expect(yield* store.runToolCalls('r1')).toEqual(calls);
    return yield* log;
  });
}

test('a deny saved after the approved call reads the Policy prevents its start', async () => {
  const { tools, sent } = noteTool();
  const rules = [{ tool: 'send_note', outcome: 'deny' }];
  const events = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      return yield* approveDuringSave(tools, asksForNotes, rules);
    }),
  );

  expect(sent).toEqual([]);
  expect(events.some((event) => event._tag === 'ToolCallStarted')).toBe(false);
  expect(events.filter((event) => event._tag === 'ToolCallDecided')).toMatchObject([
    { outcome: 'ask', tableId: asksForNotes.id },
    { outcome: 'deny', tableId: policyOf({ rules }).id, rule: { source: 'file', rule: 1 } },
  ]);
  expect(events.filter((event) => event._tag === 'ToolCallEnded')).toMatchObject([
    { step: 3, outcome: 'refused' },
  ]);
});

test.each(['deny', 'ask'])(
  'a review rule saved after reading %s keeps the existing Approval',
  async (outcome) => {
    const { tools, sent } = noteTool();
    const initial = [{ tool: 'send_note', outcome }];
    const rules = [{ tool: 'send_note', outcome: 'review' }];
    const events = await withStore(
      Effect.gen(function* () {
        yield* openTurn;
        yield* parkOnNote(tools);
        yield* savePolicy({ revision: asksForNotes.id, rules: initial });
        return yield* approveDuringSave(tools, policyOf({ rules: initial }), rules);
      }),
    );

    expect(sent).toEqual(['hi']);
    expect(events.filter((event) => event._tag === 'ApprovalRequested')).toHaveLength(1);
    expect(events.filter((event) => event._tag === 'ToolCallDecided')).toMatchObject([
      { outcome: 'ask' },
    ]);
    expect(events.findLast((event) => event._tag === 'PolicyTableRecorded')).toMatchObject({
      tableId: policyOf({ rules }).id,
      source: 'owner',
    });
    expect(events.filter((event) => event._tag === 'ToolCallStarted')).toMatchObject([
      { step: 3, principal: owner, arguments: '{"note":"hi"}' },
    ]);
    expect(events.filter((event) => event._tag === 'ToolCallEnded')).toMatchObject([
      { step: 4, outcome: 'returned' },
    ]);
  },
);

test('a deny saved after the approved start commits does not revoke the call', async () => {
  const { tools, sent } = noteTool();
  const events = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* openTurn;
      yield* parkOnNote(tools);
      const deny = savePolicy({
        revision: asksForNotes.id,
        rules: [{ tool: 'send_note', outcome: 'deny' }],
      }).pipe(Effect.provideService(ThreadStore, store), Effect.orDie);
      yield* answer({
        approvalId: 'approval-1',
        answer: 'approved',
        tools,
        policy: asksForNotes,
      }).pipe(
        Effect.provideService(ThreadStore, {
          ...store,
          executeAll: (commands) =>
            store
              .executeAll(commands)
              .pipe(
                Effect.tap((records) =>
                  records.some(({ event }) => event._tag === 'ToolCallStarted')
                    ? deny
                    : Effect.void,
                ),
              ),
        }),
      );
      return yield* log;
    }),
  );

  expect(sent).toEqual(['hi']);
  const start = events.findIndex((event) => event._tag === 'ToolCallStarted');
  expect(events.slice(start, start + 3)).toMatchObject([
    { _tag: 'ToolCallStarted' },
    { _tag: 'PolicyTableRecorded', source: 'owner' },
    { _tag: 'ToolCallEnded', outcome: 'returned' },
  ]);
});

test('an approval does not run a call that a table the owner saved while the Run waited denies, and the model is told why', async () => {
  const { tools, sent } = noteTool();
  const denies = [{ tool: 'send_note', outcome: 'deny' }];
  const deniesNotes = policyOf({ rules: denies });

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      yield* savePolicy({ revision: asksForNotes.id, rules: denies });
      yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: deniesNotes });
      return yield* log;
    }),
  );

  expect(sent).toEqual([]);
  // The refusal has a decision of its own, which names the rule that denies
  // the call and the table the owner saved; no table is recorded with it.
  const refusal = result.findIndex(({ _tag }) => _tag === 'ToolCallEnded');
  expect(result.filter(({ _tag }) => _tag === 'ToolCallDecided')).toMatchObject([
    { outcome: 'ask', tableId: asksForNotes.id },
    { outcome: 'deny', rule: { source: 'file', rule: 1 }, tableId: deniesNotes.id },
  ]);
  expect(result[refusal - 1]).toMatchObject({ _tag: 'ToolCallDecided', outcome: 'deny' });
  expect(
    result.flatMap((event) =>
      event._tag === 'PolicyTableRecorded' ? [[event.tableId, event.source]] : [],
    ),
  ).toEqual([
    [asksForNotes.id, 'file'],
    [deniesNotes.id, 'owner'],
  ]);
  expect(result.findLastIndex(({ _tag }) => _tag === 'PolicyTableRecorded')).toBeLessThan(
    result.findIndex(({ _tag }) => _tag === 'ApprovalAnswered'),
  );
  expect(result[refusal]).toMatchObject({
    outcome: 'refused',
    content: expect.stringMatching(/but the Policy now denies it, so Odin did not run it\.$/),
  });
});

test('an approval stands when the Policy in force at the answer allows, reviews or asks: the call runs, and is never asked about twice', async () => {
  const { tools, sent } = noteTool();
  const reviewsNotes = policyOf({ rules: [{ tool: 'send_note', outcome: 'review' }] });

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: reviewsNotes });
      return yield* log;
    }),
  );

  expect(sent).toEqual(['hi']);
  expect(result.filter(({ _tag }) => _tag === 'ApprovalRequested')).toHaveLength(1);
  expect(result.filter(({ _tag }) => _tag === 'ToolCallDecided')).toHaveLength(1);
});

test('a second answer to the same Approval is refused, and so is an answer to an unknown Approval', async () => {
  const { tools } = noteTool();

  const [second, unknown] = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      yield* answer({ approvalId: 'approval-1', answer: 'declined', tools, policy: asksForNotes });
      return [
        yield* Effect.flip(
          answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: asksForNotes }),
        ),
        yield* Effect.flip(
          answer({ approvalId: 'approval-9', answer: 'approved', tools, policy: asksForNotes }),
        ),
      ] as const;
    }),
  );

  expect(second).toMatchObject({
    _tag: 'CommandRejected',
    rule: 'ApprovalAnswered',
    message: 'This Approval was already answered: the owner declined it.',
  });
  expect(unknown).toMatchObject({ _tag: 'CommandRejected', rule: 'ApprovalNotFound' });
});

test('a reply with several calls that ask records one Approval each, and the Run continues only when the last is answered, in any order', async () => {
  const { tools, sent } = noteTool();

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* runLoop({
        responses: [{ toolCalls: [noteCall('call-1', 'one'), noteCall('call-2', 'two')] }],
        tools,
        policy: asksForNotes,
      });
      const requested = (yield* log).filter(({ _tag }) => _tag === 'ApprovalRequested');
      const first = yield* answer({
        approvalId: 'approval-2',
        answer: 'approved',
        tools,
        policy: asksForNotes,
      });
      const statusBetween = yield* runStatus;
      const second = yield* answer({
        approvalId: 'approval-1',
        answer: 'declined',
        tools,
        policy: asksForNotes,
      });
      return { requested, first, statusBetween, second, log: yield* log, status: yield* runStatus };
    }),
  );

  expect(result.requested).toMatchObject([
    { approvalId: 'approval-1', toolCallId: 'odin-call-1' },
    { approvalId: 'approval-2', toolCallId: 'odin-call-2' },
  ]);
  expect(result.first).toEqual(Option.none());
  expect(result.statusBetween).toEqual(Option.some('waiting'));
  expect(Option.isSome(result.second)).toBe(true);
  expect(sent).toEqual(['two']);
  // The calls end in the order the model made them, after both answers.
  expect(
    result.log.flatMap((event) =>
      event._tag === 'ApprovalAnswered' || event._tag === 'ToolCallEnded'
        ? [`${event._tag} ${event.toolCallId} ${event.step}`]
        : [],
    ),
  ).toEqual([
    'ApprovalAnswered odin-call-2 2',
    'ApprovalAnswered odin-call-1 3',
    'ToolCallEnded odin-call-1 4',
    'ToolCallEnded odin-call-2 6',
  ]);
  expect(result.status).toEqual(Option.some('completed'));
});

test('only the calls the Policy allows run before the Run waits, and their results are in place when it continues', async () => {
  const { tools: noteTools, sent } = noteTool();
  const looked: Array<string> = [];
  const lookup = defineTool({
    name: 'lookup_word',
    description: 'Look a word up.',
    toolClass: 'read',
    input: Schema.Struct({ word: Schema.String }),
    run: ({ word }) =>
      Effect.sync(() => {
        looked.push(word);
        return { word };
      }),
    approval: ({ word }) => ({ request: `Look up ${word}?`, approve: 'Look', deny: 'Don’t' }),
  });
  const tools = toolRegistry([...noteTools.tools, lookup]);

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* runLoop({
        responses: [
          {
            toolCalls: [
              noteCall('call-1', 'hi'),
              { id: 'call-2', name: 'lookup_word', arguments: '{"word":"Run"}' },
            ],
          },
        ],
        tools,
        policy: asksForNotes,
      });
      return { log: yield* log, status: yield* runStatus };
    }),
  );

  expect(looked).toEqual(['Run']);
  expect(sent).toEqual([]);
  expect(result.status).toEqual(Option.some('waiting'));
  expect(result.log.map(({ _tag }) => _tag).slice(-3)).toEqual([
    'ToolCallStarted',
    'ToolCallEnded',
    'RunWaiting',
  ]);
});

test('Stop ends a waiting Run and retires its Approval unanswered, and the next context has a result for the call', async () => {
  const { tools, sent } = noteTool();

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'StopRun', runId: 'r1', principal: owner });
      const late = yield* Effect.flip(
        answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: asksForNotes }),
      );
      return {
        log: yield* log,
        status: yield* runStatus,
        approvals: yield* store.approvals('t1'),
        messages: yield* store.contextMessages('t1'),
        late,
      };
    }),
  );

  expect(sent).toEqual([]);
  expect(result.status).toEqual(Option.some('stopped'));
  expect(result.log.slice(-2)).toEqual([
    {
      _tag: 'ToolCallEnded',
      threadId: 't1',
      runId: 'r1',
      step: 2,
      toolCallId: 'odin-call-1',
      outcome: 'not-run',
      content: toolCallRetired,
      durationMs: null,
      nothingToReport: false,
    },
    { _tag: 'RunStopped', threadId: 't1', runId: 'r1', principal: owner },
  ]);
  expect(result.approvals).toMatchObject([{ id: 'approval-1', state: { kind: 'retired' } }]);
  expect(result.messages.at(-1)).toMatchObject({
    role: 'tool',
    toolCallId: 'odin-call-1',
    text: toolCallRetired,
  });
  expect(result.late).toMatchObject({
    _tag: 'CommandRejected',
    rule: 'RunNotWaiting',
    message: 'Run r1 is no longer waiting for this Approval: it stopped.',
  });
});

test('a Run stopped after its answer commits, before its continuation starts, makes no Model call and runs nothing', async () => {
  const { tools, sent } = noteTool();

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      const store = yield* ThreadStore;
      const continued = Option.getOrThrow(
        yield* answerApproval({
          approvalId: 'approval-1',
          answer: 'approved',
          principal: owner,
          inForce,
          newLiveOutputId: () => 'o2',
        }),
      );
      // A Stop that finds no live handle yet: the store records it alone.
      yield* store.execute({ _tag: 'StopRun', runId: 'r1', principal: owner });
      const before = (yield* store.modelCalls('r1')).length;
      // The continuation finds the Run ended; however it ends, it records nothing.
      yield* Effect.exit(
        runLoop({
          responses: [{ text: 'Done.' }],
          tools,
          policy: asksForNotes,
          step: continued.step + 1,
        }),
      );
      return {
        before,
        after: (yield* store.modelCalls('r1')).length,
        status: yield* runStatus,
        tags: (yield* log).map(({ _tag }) => _tag),
      };
    }),
  );

  expect(sent).toEqual([]);
  expect(result.after).toBe(result.before);
  expect(result.status).toEqual(Option.some('stopped'));
  expect(result.tags.at(-1)).toBe('RunStopped');
});

test('a Thread with a waiting Run takes no new Input and cannot be settled, and says it waits for the owner', async () => {
  const { tools } = noteTool();

  const [send, settle] = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      const store = yield* ThreadStore;
      return [
        yield* Effect.flip(
          store.executeAll([
            {
              _tag: 'ReceiveInput',
              threadId: 't1',
              inputId: 'i2',
              principal: owner,
              input: { kind: 'chat', text: 'And another?' },
            },
            { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
          ]),
        ),
        yield* Effect.flip(
          store.execute({ _tag: 'SettleThread', agentId: 'Odin', threadId: 't1' }),
        ),
      ] as const;
    }),
  );

  expect(send).toMatchObject({
    rule: 'ThreadBusy',
    message:
      'Thread t1 has Run r1 waiting for your answer to an Approval. Answer it or stop the Run before sending another message.',
  });
  expect(settle).toMatchObject({
    rule: 'ThreadRunning',
    message:
      'This Thread is waiting for your answer to an Approval. Answer it or stop the Run before you settle it.',
  });
});

test('the limit of Model calls counts across a wait', async () => {
  const { tools, sent } = noteTool();

  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* parkOnNote(tools);
      const continued = yield* answerApproval({
        approvalId: 'approval-1',
        answer: 'approved',
        principal: owner,
        inForce,
        newLiveOutputId: () => 'o2',
      });
      const model = scriptedCompletions([{ text: 'Never sent.' }]);
      // One Model call made before the wait reaches a limit of one.
      const chunks = yield* underPolicy(
        asksForNotes,
        recordRun({
          runId: 'r1',
          threadId: 't1',
          step: Option.getOrThrow(continued).step + 1,
          model: modelSelection,
          tools,
          maxModelCalls: 1,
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
      ).pipe(Stream.runCollect);
      return { chunks: [...chunks], status: yield* runStatus, requests: model.state.requests };
    }),
  );

  expect(sent).toEqual([]);
  expect(result.requests).toBe(0);
  expect(result.status).toEqual(Option.some('failed'));
  expect(result.chunks.at(-1)).toMatchObject({
    type: 'RUN_ERROR',
    message: 'The Run made 1 Model calls without finishing, which is the most a Run may make.',
  });
});

test('rebuilding the projections reproduces each Approval and the waiting Run', async () => {
  const { tools } = noteTool();

  const [live, rebuilt] = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* runLoop({
        responses: [{ toolCalls: [noteCall('call-1', 'one'), noteCall('call-2', 'two')] }],
        tools,
        policy: asksForNotes,
      });
      yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: asksForNotes });
      const sql = yield* SqlClient.SqlClient;
      const rows = Effect.all({
        approvals: sql`SELECT * FROM approvals ORDER BY id`,
        runs: sql`SELECT * FROM runs ORDER BY id`,
      });
      const before = yield* rows;
      yield* (yield* ThreadStore).rebuildProjections;
      return [before, yield* rows] as const;
    }),
  );

  expect(rebuilt).toEqual(live);
  expect(live.approvals).toMatchObject([
    { id: 'approval-1', state: 'approved', answered_by: '{"kind":"owner"}' },
    { id: 'approval-2', state: 'waiting', answered_by: null },
  ]);
  expect(live.runs).toMatchObject([{ id: 'r1', status: 'waiting' }]);
});

test('upgrading a store from before waiting Runs gives what a rebuild gives', async () => {
  const { tools } = noteTool();
  await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* runLoop({ responses: [{ text: 'Hello.' }], tools, policy: asksForNotes });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TABLE approvals`;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 11`;
    }),
  );

  const [upgraded, rebuilt] = await withStore(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = Effect.all({
        approvals: sql`SELECT * FROM approvals`,
        runs: sql`SELECT * FROM runs`,
      });
      const before = yield* rows;
      yield* (yield* ThreadStore).rebuildProjections;
      return [before, yield* rows] as const;
    }),
  );

  expect(upgraded).toEqual(rebuilt);
  expect(upgraded.approvals).toEqual([]);
});

test('a denial settles on completion, survives replay and cannot settle a later Run after Undo', async () => {
  const { tools } = noteTool();
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* openTurn;
      yield* parkOnNote(tools);
      yield* answer({ approvalId: 'approval-1', answer: 'declined', tools, policy: asksForNotes });
      const { sequence, recordedAt } = (yield* store.events).at(-1)!;
      const before = yield* store.chatView('Odin');
      expect(before.threads[0]).toMatchObject({
        settledAt: recordedAt,
        autoSettledSequence: sequence,
      });
      yield* store.rebuildProjections;
      expect(yield* store.chatView('Odin')).toEqual(before);
      const undo = {
        _tag: 'ReturnThread',
        agentId: 'Odin',
        threadId: 't1',
        autoSettledSequence: sequence,
      } as const;
      expect(yield* store.execute({ ...undo, autoSettledSequence: sequence - 1 })).toEqual([]);
      expect(yield* store.execute(undo)).toHaveLength(1);
      yield* store.executeAll([
        {
          _tag: 'ReceiveInput',
          threadId: 't1',
          inputId: 'i2',
          principal: owner,
          input: { kind: 'chat', text: 'Thanks' },
        },
        { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
        { _tag: 'CompleteRun', runId: 'r2' },
      ]);
      const [row] = (yield* store.chatView('Odin')).threads;
      expect(row?.settledAt).toBeNull();
      expect(row?.autoSettledSequence).toBeUndefined();
      yield* store.execute({ _tag: 'SettleThread', agentId: 'Odin', threadId: 't1' });
      expect(yield* store.execute(undo)).toEqual([]);
    }),
  );
});

// ---- The owner's choices (docs/thread-store.md, "The owner's choices")

/** The filing tools of Run r1 in Thread t1. */
const filing = Effect.map(ThreadStore, (store) =>
  toolRegistry(filingTools({ store, agentName: 'Odin', threadId: 't1', runId: 'r1' })),
);
const ownerRename = (title: string): Command => ({
  _tag: 'RenameThread',
  agentId: 'Odin',
  threadId: 't1',
  principal: owner,
  title,
  source: 'owner',
});
const renameCall = (title: string) => ({
  id: 'call-1',
  name: 'rename_thread',
  arguments: JSON.stringify({ title }),
});
/** Thread t1's title, Topic, and whether each is the owner's. */
const filed = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(store.threadFiling({ agentName: 'Odin', threadId: 't1' }), (found) => {
    const { title, titleByOwner, topicId, topicByOwner } = Option.getOrThrow(found);
    return { title, titleByOwner, topicId, topicByOwner };
  }),
);

/** Parks Run r1 on the Agent's rename of Thread t1, which the owner titled, under the default Policy. */
const parkOnOwnersTitle = Effect.gen(function* () {
  yield* openTurn;
  yield* (yield* ThreadStore).execute(ownerRename('Restart valhalla Saturday'));
  const tools = yield* filing;
  yield* runLoop({
    responses: [{ toolCalls: [renameCall('Fleet restart plan')] }],
    tools,
    policy: defaultPolicy,
  });
  return tools;
});

test('the Agent’s rename of a title the owner gave waits for the owner, and declined leaves the Thread unchanged', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const tools = yield* parkOnOwnersTitle;
      const waiting = { status: yield* runStatus, log: yield* log };
      yield* answer({ approvalId: 'approval-1', answer: 'declined', tools, policy: defaultPolicy });
      return { waiting, after: yield* filed };
    }),
  );

  expect(result.waiting.status).toEqual(Option.some('waiting'));
  expect(result.waiting.log.find(({ _tag }) => _tag === 'ApprovalRequested')).toMatchObject({
    why: { source: 'owner-choice', choice: 'title' },
    text: {
      request:
        'Rename this Thread to “\u2068Fleet restart plan\u2069”? You titled it “\u2068Restart valhalla Saturday\u2069”.',
    },
  });
  expect(result.after).toMatchObject({ title: 'Restart valhalla Saturday', titleByOwner: true });
});

test('the Agent’s rename the owner approved runs, and the title is no longer the owner’s', async () => {
  const [after, renamed] = await withStore(
    Effect.gen(function* () {
      const tools = yield* parkOnOwnersTitle;
      yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: defaultPolicy });
      return [yield* filed, (yield* log).filter(({ _tag }) => _tag === 'ThreadRenamed')] as const;
    }),
  );

  expect(after).toMatchObject({ title: 'Fleet restart plan', titleByOwner: false });
  expect(renamed.at(-1)).toMatchObject({ title: 'Fleet restart plan', source: 'agent' });
});

test('a title the owner changes while the call waits makes the approved call fail and change nothing', async () => {
  const [after, ended] = await withStore(
    Effect.gen(function* () {
      const tools = yield* parkOnOwnersTitle;
      yield* (yield* ThreadStore).execute(ownerRename('Valhalla on Sunday'));
      yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: defaultPolicy });
      return [yield* filed, (yield* log).find(({ _tag }) => _tag === 'ToolCallEnded')] as const;
    }),
  );

  expect(after).toMatchObject({ title: 'Valhalla on Sunday', titleByOwner: true });
  expect(ended).toMatchObject({ outcome: 'failed' });
  expect(ended?._tag === 'ToolCallEnded' && ended.content).toMatch(
    /\nThis Thread’s title changed while the call waited, so Odin did not rename it\.$/,
  );
});

test('the Agent’s move of a Thread the owner filed waits for the owner', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* (yield* ThreadStore).executeAll([
        { _tag: 'CreateTopic', agentId: 'Odin', topicId: 'fleet', name: 'Fleet' },
        { _tag: 'CreateTopic', agentId: 'Odin', topicId: 'infra', name: 'Infrastructure' },
        {
          _tag: 'MoveThread',
          agentId: 'Odin',
          threadId: 't1',
          from: null,
          topicId: 'fleet',
          source: 'owner',
        },
      ]);
      yield* runLoop({
        responses: [
          {
            toolCalls: [
              {
                id: 'call-1',
                name: 'move_thread',
                arguments: JSON.stringify({ threadId: 't1', topic: 'Infrastructure' }),
              },
            ],
          },
        ],
        tools: yield* filing,
        policy: defaultPolicy,
      });
      return { status: yield* runStatus, log: yield* log, after: yield* filed };
    }),
  );

  expect(result.status).toEqual(Option.some('waiting'));
  expect(result.log.find(({ _tag }) => _tag === 'ApprovalRequested')).toMatchObject({
    why: { source: 'owner-choice', choice: 'topic' },
    text: {
      request:
        'Move this Thread to \u2068Infrastructure\u2069? You filed it under \u2068Fleet\u2069.',
    },
  });
  expect(result.after).toMatchObject({ topicId: 'fleet', topicByOwner: true });
});

test('a Topic the owner changes while a move waits makes the approved move fail, even when its destination is gone', async () => {
  const [after, ended] = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'CreateTopic', agentId: 'Odin', topicId: 'fleet', name: 'Fleet' },
        { _tag: 'CreateTopic', agentId: 'Odin', topicId: 'infra', name: 'Infrastructure' },
        {
          _tag: 'MoveThread',
          agentId: 'Odin',
          threadId: 't1',
          from: null,
          topicId: 'fleet',
          source: 'owner',
        },
      ]);
      const tools = yield* filing;
      yield* runLoop({
        responses: [
          {
            toolCalls: [
              {
                id: 'call-1',
                name: 'move_thread',
                arguments: JSON.stringify({ threadId: 't1', topic: 'Infrastructure' }),
              },
            ],
          },
        ],
        tools,
        policy: defaultPolicy,
      });
      const { topics } = Option.getOrThrow(
        yield* store.threadFiling({ agentName: 'Odin', threadId: 't1' }),
      );
      yield* store.executeAll([
        {
          _tag: 'MoveThread',
          agentId: 'Odin',
          threadId: 't1',
          from: 'fleet',
          topicId: null,
          source: 'owner',
        },
        {
          _tag: 'RemoveTopic',
          agentId: 'Odin',
          topicId: 'infra',
          revision: topics.find(({ id }) => id === 'infra')!.revision,
        },
      ]);
      yield* answer({ approvalId: 'approval-1', answer: 'approved', tools, policy: defaultPolicy });
      return [yield* filed, (yield* log).find(({ _tag }) => _tag === 'ToolCallEnded')] as const;
    }),
  );

  expect(after).toMatchObject({ topicId: null, topicByOwner: true });
  expect(ended).toMatchObject({ outcome: 'failed' });
  expect(ended?._tag === 'ToolCallEnded' && ended.content).toMatch(
    /\nThe Thread’s Topic changed while the call waited, so Odin did not move it\.$/,
  );
});

test('the Agent renames a Thread the owner has not titled under the Policy as before, without asking', async () => {
  const [after, events] = await withStore(
    Effect.gen(function* () {
      yield* openTurn;
      yield* runLoop({
        responses: [{ toolCalls: [renameCall('Fleet restart plan')] }, { text: 'Renamed.' }],
        tools: yield* filing,
        policy: defaultPolicy,
      });
      return [yield* filed, yield* log] as const;
    }),
  );

  expect(after).toMatchObject({ title: 'Fleet restart plan', titleByOwner: false });
  expect(events.some(({ _tag }) => _tag === 'ApprovalRequested')).toBe(false);
  expect(events.find(({ _tag }) => _tag === 'ToolCallDecided')).toMatchObject({
    outcome: 'allow',
    ownerChoice: { choice: 'title', value: 'Send my notes.', byOwner: false, raised: false },
  });
});
