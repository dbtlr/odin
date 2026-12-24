import { expect, test } from 'vite-plus/test';
import { chatViewOf, filingChange } from '../src/thread-store/chat-view.ts';
import { approvalAnswered } from '../src/thread-store/record-run.ts';
import type { OdinEvent, StoredEvent } from '../src/thread-store/events.ts';

const inForce = {
  sections: { identity: 'a', instructions: 'b', model: 'c', phrases: 'd' },
  model: { provider: 'Default', model: 'm' },
  serverVersion: '0',
};

const at = (sequence: number, recordedAt: string, event: OdinEvent): StoredEvent => ({
  sequence,
  eventId: `e${sequence}`,
  streamId: 'thread:t1',
  streamVersion: sequence,
  recordedAt,
  event,
});

test('a Run that continued after a restart is timed from when it continued', () => {
  const view = chatViewOf(
    [
      at(1, '2026-12-12T11:00:00.000Z', {
        _tag: 'ThreadOpened',
        threadId: 't1',
        agentName: 'Odin',
      }),
      at(2, '2026-12-12T11:00:00.000Z', {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i1',
        principal: { kind: 'owner' },
        input: { kind: 'chat', text: 'Hello?', attachments: [] },
      }),
      at(3, '2026-12-12T11:00:00.000Z', {
        _tag: 'RunStarted',
        threadId: 't1',
        runId: 'r1',
        inputId: 'i1',
        inForce,
      }),
      at(4, '2026-12-12T11:30:00.000Z', {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 0,
        liveOutputId: 'o2',
        inForce,
        cause: 'restart',
      }),
      at(5, '2026-12-12T11:30:14.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: 'Hi.',
        toolCalls: [],
      }),
      at(6, '2026-12-12T11:30:14.000Z', { _tag: 'RunCompleted', threadId: 't1', runId: 'r1' }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  // The restart, then the continuation, then the end: never a start that
  // comes before the restart, and never a duration that counts the outage.
  expect(view.transcript[0]).toMatchObject({
    restartedAt: '2026-12-12T11:30:00.000Z',
    startedAt: '2026-12-12T11:30:00.000Z',
    endedAt: '2026-12-12T11:30:14.000Z',
    liveOutput: 'o2',
    status: 'completed',
  });
});

test('a Request says when it was asked, not when a restart continued it', () => {
  const asked = '2026-12-12T11:00:00.000Z';
  const continued = '2026-12-12T11:30:00.000Z';
  const view = chatViewOf(
    [
      at(1, asked, { _tag: 'ThreadOpened', threadId: 't1', agentName: 'Odin' }),
      at(2, asked, {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i1',
        principal: { kind: 'caller', name: 'norn on asgard' },
        input: { kind: 'request', requestId: 'q1', text: 'What is a norn?', attachments: [] },
      }),
      at(3, asked, { _tag: 'RunStarted', threadId: 't1', runId: 'r1', inputId: 'i1', inForce }),
      at(4, continued, {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 0,
        liveOutputId: 'o2',
        inForce,
        cause: 'restart',
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );
  expect(view.transcript[0]).toMatchObject({ askedAt: asked, startedAt: continued });
});

test('a call the Policy refused is listed as not run, and its decision is not a reply or an end', () => {
  const view = chatViewOf(
    [
      at(1, '2026-12-12T11:00:00.000Z', {
        _tag: 'ThreadOpened',
        threadId: 't1',
        agentName: 'Odin',
      }),
      at(2, '2026-12-12T11:00:00.000Z', {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i1',
        principal: { kind: 'owner' },
        input: { kind: 'chat', text: 'Send it', attachments: [] },
      }),
      at(3, '2026-12-12T11:00:00.000Z', {
        _tag: 'RunStarted',
        threadId: 't1',
        runId: 'r1',
        inputId: 'i1',
        inForce,
      }),
      at(4, '2026-12-12T11:00:01.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{}' }],
      }),
      at(5, '2026-12-12T11:00:01.000Z', {
        _tag: 'ToolCallDecided',
        threadId: 't1',
        runId: 'r1',
        toolCallId: 'call-1',
        toolClass: 'consequential',
        principal: { kind: 'owner' },
        outcome: 'deny',
        rule: { source: 'file', rule: 1 },
        tableId: 'p1',
        raisedForUnreadableRule: false,
        ownerChoice: null,
        advanceApproval: null,
      }),
      at(6, '2026-12-12T11:00:01.000Z', {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        toolCallId: 'call-1',
        outcome: 'refused',
        content: 'The Policy denies this tool call.',
        durationMs: null,
        nothingToReport: false,
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  expect(view.transcript[0]).toMatchObject({
    status: 'thinking',
    toolCalls: [{ id: 'call-1', name: 'send_note', outcome: 'not-run', durationMs: null }],
  });
});

/** A Run r1 on Thread t1 whose reply asked the owner about one call, up to the wait. */
const askedRun: ReadonlyArray<StoredEvent> = [
  at(1, '2026-12-12T11:00:00.000Z', { _tag: 'ThreadOpened', threadId: 't1', agentName: 'Odin' }),
  at(2, '2026-12-12T11:00:00.000Z', {
    _tag: 'InputReceived',
    threadId: 't1',
    inputId: 'i1',
    principal: { kind: 'owner' },
    input: { kind: 'chat', text: 'Send it.', attachments: [] },
  }),
  at(3, '2026-12-12T11:00:00.000Z', {
    _tag: 'RunStarted',
    threadId: 't1',
    runId: 'r1',
    inputId: 'i1',
    inForce,
  }),
  at(4, '2026-12-12T11:00:02.000Z', {
    _tag: 'AssistantMessageRecorded',
    threadId: 't1',
    runId: 'r1',
    step: 1,
    modelCallId: 'c1',
    messageId: 'm1',
    text: '',
    toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{"note":"hi"}' }],
  }),
  at(5, '2026-12-12T11:00:03.000Z', {
    _tag: 'ApprovalRequested',
    threadId: 't1',
    runId: 'r1',
    approvalId: 'a1',
    toolCallId: 'call-1',
    toolName: 'send_note',
    text: { request: 'Send the note “hi”?', approve: 'Send it', deny: 'Don’t send it' },
    why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  }),
  at(6, '2026-12-12T11:00:03.000Z', { _tag: 'RunWaiting', threadId: 't1', runId: 'r1' }),
];

const askedApproval = {
  id: 'a1',
  toolCallId: 'call-1',
  toolName: 'send_note',
  request: 'Send the note “hi”?',
  approve: 'Send it',
  deny: 'Don’t send it',
  why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  requestedAt: '2026-12-12T11:00:03.000Z',
};

test('a waiting Run shows as waiting, with the Approval it waits on, in the list and the transcript', () => {
  const view = chatViewOf(askedRun, 't1', [], new Map(), new Map());

  expect(view.threads[0]?.latest).toMatchObject({
    status: 'waiting',
    liveOutput: 'r1',
    approvals: [{ ...askedApproval, state: 'waiting' }],
  });
  expect(view.threads[0]?.latest?.endedAt).toBeUndefined();
  expect(view.transcript[0]).toMatchObject({
    status: 'waiting',
    approvals: [{ ...askedApproval, state: 'waiting' }],
  });
});

test('an answer continues the Run with a new live output, and its Approval keeps the answer and when it came', () => {
  const view = chatViewOf(
    [
      ...askedRun,
      at(7, '2026-12-12T11:05:03.000Z', {
        _tag: 'ApprovalAnswered',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        approvalId: 'a1',
        toolCallId: 'call-1',
        answer: 'approved',
        principal: { kind: 'owner' },
        waitedMs: 300_000,
      }),
      at(8, '2026-12-12T11:05:03.000Z', {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        liveOutputId: 'o2',
        inForce,
        cause: 'answer',
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  const entry = view.transcript[0];
  expect(entry).toMatchObject({
    status: 'thinking',
    liveOutput: 'o2',
    startedAt: '2026-12-12T11:00:00.000Z',
    approvals: [
      {
        ...askedApproval,
        state: 'approved',
        answeredAt: '2026-12-12T11:05:03.000Z',
        waitedMs: 300_000,
      },
    ],
  });
  // An answer is not a restart.
  expect(entry?.restartedAt).toBeUndefined();
});

test('a waiting Run that the owner stops retires its Approval unanswered', () => {
  const view = chatViewOf(
    [
      ...askedRun,
      at(7, '2026-12-12T11:06:00.000Z', {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        toolCallId: 'call-1',
        outcome: 'not-run',
        content: 'Retired.',
        durationMs: null,
        nothingToReport: false,
      }),
      at(8, '2026-12-12T11:06:00.000Z', {
        _tag: 'RunStopped',
        threadId: 't1',
        runId: 'r1',
        principal: { kind: 'owner' },
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  expect(view.transcript[0]).toMatchObject({
    status: 'stopped',
    endedAt: '2026-12-12T11:06:00.000Z',
    approvals: [{ ...askedApproval, state: 'retired' }],
  });
});

test('an Approval knows how many of its Run’s replies came before it was asked, so the page shows it where the Run waited', () => {
  const [opened, received, started, , asked, waiting] = askedRun;
  const view = chatViewOf(
    [
      opened,
      received,
      started,
      at(4, '2026-12-12T11:00:02.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: 'I’ll send it once you say so.',
        toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{"note":"hi"}' }],
      }),
      asked,
      waiting,
      at(7, '2026-12-12T11:05:03.000Z', {
        _tag: 'ApprovalAnswered',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        approvalId: 'a1',
        toolCallId: 'call-1',
        answer: 'approved',
        principal: { kind: 'owner' },
        waitedMs: 300_000,
      }),
      at(8, '2026-12-12T11:05:04.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 4,
        modelCallId: 'c2',
        messageId: 'm2',
        text: 'Sent.',
        toolCalls: [],
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  expect(view.transcript[0]?.replies).toEqual(['I’ll send it once you say so.', 'Sent.']);
  expect(view.transcript[0]?.approvals).toMatchObject([{ id: 'a1', afterReplies: 1 }]);
});

test('a returned filing tool that changed something says what changed, from its arguments and its result', () => {
  const calls = [
    [
      'rename_thread',
      { title: 'Fleet restart plan' },
      { title: 'Fleet restart plan', renamed: true },
    ],
    ['rename_thread', { title: 'Same' }, { title: 'Same', renamed: false }],
    [
      'move_thread',
      { threadId: 't1', topic: 'infrastructure' },
      { threadId: 't1', title: 'Hello?', topic: 'Infrastructure', moved: true },
    ],
    [
      'move_thread',
      { threadId: 't9', topic: 'Unfiled' },
      { threadId: 't9', title: 'Disk\u202e alerts', topic: 'Unfiled', moved: true },
    ],
    [
      'move_thread',
      { threadId: 't1', topic: 'Unfiled' },
      { threadId: 't1', title: 'Hello?', topic: 'Unfiled', moved: true },
    ],
    ['create_topic', { name: ' Fleet ' }, { topic: 'Fleet' }],
    ['search_history', { query: 'fleet' }, { passages: [] }],
  ] as const;
  const view = chatViewOf(
    [
      at(1, '2026-12-12T11:00:00.000Z', {
        _tag: 'ThreadOpened',
        threadId: 't1',
        agentName: 'Odin',
      }),
      at(2, '2026-12-12T11:00:00.000Z', {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i1',
        principal: { kind: 'owner' },
        input: { kind: 'chat', text: 'Hello?', attachments: [] },
      }),
      at(3, '2026-12-12T11:00:00.000Z', {
        _tag: 'RunStarted',
        threadId: 't1',
        runId: 'r1',
        inputId: 'i1',
        inForce,
      }),
      at(4, '2026-12-12T11:00:01.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: '',
        toolCalls: calls.map(([name, args], index) => ({
          id: `call-${index}`,
          name,
          arguments: JSON.stringify(args),
        })),
      }),
      ...calls.map(([, , result], index) =>
        at(5 + index, '2026-12-12T11:00:02.000Z', {
          _tag: 'ToolCallEnded',
          threadId: 't1',
          runId: 'r1',
          step: 2 + index,
          toolCallId: `call-${index}`,
          outcome: 'returned',
          content: JSON.stringify(result),
          durationMs: 5,
          nothingToReport: false,
        }),
      ),
      at(20, '2026-12-12T11:00:03.000Z', {
        _tag: 'RunCompleted',
        threadId: 't1',
        runId: 'r1',
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  expect(view.transcript[0]?.toolCalls.map(({ change }) => change)).toEqual([
    'Renamed this Thread to “\u2068Fleet restart plan\u2069”',
    undefined,
    'Moved this Thread to \u2068Infrastructure\u2069',
    'Moved “\u2068Disk alerts\u2069” to Unfiled',
    'Moved this Thread to Unfiled',
    'Created the Topic “\u2068Fleet\u2069”',
    undefined,
  ]);
});

test('a filing tool the owner approved says what it changed, after the note on the answer', () => {
  const note = approvalAnswered.approved({
    kind: 'answered',
    answer: 'approved',
    answeredAt: '2026-12-12T11:00:05.000Z',
    waitedMs: 15_000,
  });
  const result = JSON.stringify({ title: 'Fleet restart plan', renamed: true });

  expect(
    filingChange('rename_thread', '{"title":"Fleet restart plan"}', `${note}\n${result}`, 't1'),
  ).toBe('Renamed this Thread to “\u2068Fleet restart plan\u2069”');
});

test('a filing tool that failed says nothing changed', () => {
  const view = chatViewOf(
    [
      ...askedRun.slice(0, 3),
      at(4, '2026-12-12T11:00:02.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'rename_thread', arguments: '{"title":"Fleet"}' }],
      }),
      at(5, '2026-12-12T11:00:03.000Z', {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        toolCallId: 'call-1',
        outcome: 'failed',
        content: 'Choose a single-line title of 1 to 80 characters.',
        durationMs: 1,
        nothingToReport: false,
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  expect(view.transcript[0]?.toolCalls[0]).not.toHaveProperty('change');
});
