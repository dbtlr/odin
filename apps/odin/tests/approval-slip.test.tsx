// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ExchangeApproval, TranscriptEntry } from '@odin/core';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { ApprovalFold, ApprovalSlip } from '../src/components/chat/approval.tsx';
import { outcome, Status } from '../src/components/chat/status.tsx';
import { Reply } from '../src/components/chat/transcript.tsx';
import { chatViewOf } from '../../../packages/core/src/thread-store/chat-view.ts';
import type { OdinEvent } from '@odin/core';

afterEach(cleanup);

const identity = { name: 'Mira', initial: 'M', avatarUrl: undefined };
const local = (hour: number, minute: number) => new Date(2026, 11, 14, hour, minute).toISOString();
const isolate = (text: string) => `\u2068${text}\u2069`;

const move: ExchangeApproval = {
  id: 'a1',
  toolCallId: 'call-1',
  toolName: 'move_thread',
  request: `Move “${isolate('Plan the picnic')}” to ${isolate('Fleet')}?`,
  approve: 'Move it',
  deny: 'Leave it',
  why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  requestedAt: local(7, 2),
  afterReplies: 1,
  state: 'waiting',
};
const rename: ExchangeApproval = {
  ...move,
  id: 'a2',
  toolCallId: 'call-2',
  toolName: 'rename_thread',
  request: `Rename this Thread to “${isolate('Picnic')}”?`,
  approve: 'Rename it',
  deny: 'Keep the title',
};
const waiting: TranscriptEntry = {
  inputId: 'i1',
  text: 'File this Thread under Fleet.',
  attachments: [],
  runId: 'r1',
  liveOutput: 'r1',
  startedAt: local(7, 2),
  status: 'waiting',
  approvals: [move],
  replies: ['I’ll move it once you say so.'],
  toolCalls: [],
};

/** A promise and the function that settles it. */
function deferred() {
  const resolvers: Array<() => void> = [];
  const promise = new Promise<void>((resolve) => {
    resolvers.push(resolve);
  });
  return {
    promise,
    resolve: () => {
      for (const resolve of resolvers) {
        resolve();
      }
    },
  };
}

test('the slip names its kind, asks the request, says why it asked, and has a button named for each action', () => {
  render(<ApprovalSlip name="Mira" approval={move} onAnswer={vi.fn()} />);

  const slip = screen.getByRole('region', { name: /Needs your approval/ });
  expect(slip.getAttribute('aria-labelledby')).toBeTruthy();
  expect(within(slip).getByText(move.request).className).toContain('slip-request');
  expect(within(slip).getByText('Your Policy asks you before this tool runs.')).toBeTruthy();
  const buttons = within(slip).getAllByRole('button');
  expect(buttons.map((button) => button.textContent)).toEqual(['Move it', 'Leave it']);
  expect(buttons[0]?.className).toContain('solid');
  expect(buttons[1]?.className).toContain('outline-action');
});

test('the detail line gives a Judge’s reason as it wrote it, and says when an unreadable rule asked', () => {
  const view = render(
    <ApprovalSlip
      name="Mira"
      approval={{ ...move, why: { source: 'judge', reason: 'The Topic is new to this Thread.' } }}
      onAnswer={vi.fn()}
    />,
  );
  expect(screen.getByText('The Topic is new to this Thread.')).toBeTruthy();

  view.rerender(
    <ApprovalSlip
      name="Mira"
      approval={{
        ...move,
        why: { source: 'policy', rule: { source: 'file', rule: 2 }, raisedForUnreadableRule: true },
      }}
      onAnswer={vi.fn()}
    />,
  );
  expect(
    screen.getByText('A Policy rule the server can’t read asks you before this tool runs.'),
  ).toBeTruthy();
});

test('when the owner titled the Thread, the detail says the Agent asks before renaming it', () => {
  render(
    <ApprovalSlip
      name="Mira"
      approval={{ ...rename, why: { source: 'owner-choice', choice: 'title' } }}
      onAnswer={vi.fn()}
    />,
  );
  expect(screen.getByText('You titled it yourself, so Mira asks before renaming it.')).toBeTruthy();
});

test('when the owner filed the Thread, the detail says the Agent asks before moving it', () => {
  render(
    <ApprovalSlip
      name="Mira"
      approval={{ ...move, why: { source: 'owner-choice', choice: 'topic' } }}
      onAnswer={vi.fn()}
    />,
  );
  expect(screen.getByText('You filed it yourself, so Mira asks before moving it.')).toBeTruthy();
});

test('text a tool or a model wrote is set as plain text: no markup and no link', () => {
  const request = 'Search your Threads for “**[mail](https://example.com)** <b>now</b>”?';
  render(
    <ApprovalSlip
      name="Mira"
      approval={{
        ...move,
        request,
        approve: '<i>Search</i>',
        why: { source: 'judge', reason: 'See https://example.com and *this*.' },
      }}
      onAnswer={vi.fn()}
    />,
  );

  expect(screen.getByText(request)).toBeTruthy();
  expect(screen.getByRole('button', { name: '<i>Search</i>' })).toBeTruthy();
  expect(screen.getByText('See https://example.com and *this*.')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(document.querySelector('b, i, strong')).toBeNull();
});

test('answering disables both buttons while the answer is in flight', async () => {
  const answered = deferred();
  const onAnswer = vi.fn(() => answered.promise);
  render(<ApprovalSlip name="Mira" approval={move} onAnswer={onAnswer} />);

  await userEvent.setup().click(screen.getByRole('button', { name: 'Leave it' }));

  expect(onAnswer).toHaveBeenCalledWith('declined');
  expect(screen.getByRole('button', { name: 'Move it' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Leave it' }).hasAttribute('disabled')).toBe(true);
  answered.resolve();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Move it' }).hasAttribute('disabled')).toBe(false),
  );
});

test('a refused answer keeps the slip and shows the server’s sentence as the page shows other refusals', async () => {
  const sentence = 'Run r1 is no longer waiting for this Approval: it stopped.';
  render(
    <ApprovalSlip
      name="Mira"
      approval={move}
      onAnswer={() => Promise.reject(new Error(sentence))}
    />,
  );

  await userEvent.setup().click(screen.getByRole('button', { name: 'Move it' }));

  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('notice');
  expect(alert.textContent).toContain(sentence);
  expect(screen.getByRole('button', { name: 'Move it' }).hasAttribute('disabled')).toBe(false);
});

test('an answered slip folds to a sentence with the outcome and the time, and opens to what was asked', async () => {
  const view = render(
    <ApprovalFold name="Mira" approval={{ ...move, state: 'approved', answeredAt: local(7, 3) }} />,
  );
  const fold = screen.getByRole('button', { name: 'You approved move_thread at 07:03' });
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText(move.request)).toBeNull();

  await userEvent.setup().click(fold);

  expect(fold.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText(move.request)).toBeTruthy();
  expect(screen.getByText('Your Policy asks you before this tool runs.')).toBeTruthy();

  view.rerender(
    <ApprovalFold
      name="Mira"
      approval={{ ...rename, state: 'declined', answeredAt: local(7, 3) }}
    />,
  );
  expect(screen.getByRole('button', { name: 'You declined rename_thread at 07:03' })).toBeTruthy();
  view.rerender(<ApprovalFold name="Mira" approval={{ ...rename, state: 'retired' }} />);
  expect(screen.getByRole('button', { name: 'You stopped before answering' })).toBeTruthy();
});

test('a waiting reply shows the lamp and “Waiting for you” in its byline, and its slip after what it said', () => {
  render(<Reply identity={identity} entry={waiting} answer={vi.fn()} />);

  expect(screen.getByText('Waiting for you')).toBeTruthy();
  const said = screen.getByText('I’ll move it once you say so.');
  const slip = screen.getByRole('region', { name: /Needs your approval/ });
  expect(said.compareDocumentPosition(slip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('Approvals of one Run stack in call order; answered ones show folded and the rest stay open', () => {
  const view = render(
    <Reply
      identity={identity}
      entry={{ ...waiting, approvals: [move, rename] }}
      answer={vi.fn()}
    />,
  );
  expect(
    screen
      .getAllByRole('region', { name: /Needs your approval/ })
      .map((slip) => within(slip).getAllByRole('button')[0]?.textContent),
  ).toEqual(['Move it', 'Rename it']);

  view.rerender(
    <Reply
      identity={identity}
      entry={{
        ...waiting,
        approvals: [{ ...move, state: 'approved', answeredAt: local(7, 3) }, rename],
      }}
      answer={vi.fn()}
    />,
  );
  const fold = screen.getByRole('button', { name: 'You approved move_thread at 07:03' });
  const slip = screen.getByRole('region', { name: /Needs your approval/ });
  expect(fold.compareDocumentPosition(slip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(slip).getByRole('button', { name: 'Rename it' })).toBeTruthy();
});

test('the fold stays where the Run waited, and what the Run said after the answer follows it', () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...waiting,
        status: 'completed',
        endedAt: local(7, 4),
        approvals: [{ ...move, state: 'approved', answeredAt: local(7, 3) }],
        replies: ['I’ll move it once you say so.', 'Moved.'],
      }}
    />,
  );

  const before = screen.getByText('I’ll move it once you say so.');
  const fold = screen.getByRole('button', { name: 'You approved move_thread at 07:03' });
  const after = screen.getByText('Moved.');
  expect(before.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(fold.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('a slip retired by Stop folds to “You stopped before answering” above the stopped reply', () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...waiting,
        status: 'stopped',
        endedAt: local(7, 5),
        approvals: [{ ...move, state: 'retired' }],
      }}
      again={vi.fn()}
    />,
  );

  const fold = screen.getByRole('button', { name: 'You stopped before answering' });
  const byline = screen.getByRole('button', { name: /Stopped by you after/ });
  const said = screen.getByText('I’ll move it once you say so.');
  const again = screen.getByRole('button', { name: 'Send again' });
  for (const after of [byline, said, again]) {
    expect(fold.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(fold.closest('.reply')).toBeNull();
  expect(screen.queryByRole('region', { name: /Needs your approval/ })).toBeNull();
});

test('an Approval never answered because its Run failed or was cut off says so, and does not say the owner stopped', () => {
  const retired = [{ ...move, state: 'retired' as const }];
  const { unmount } = render(
    <Reply
      identity={identity}
      entry={{
        ...waiting,
        status: 'failed',
        endedAt: local(7, 5),
        reason: 'No.',
        approvals: retired,
      }}
      again={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Not answered before the reply failed' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'You stopped before answering' })).toBeNull();
  unmount();

  render(
    <Reply
      identity={identity}
      entry={{ ...waiting, status: 'cut-off', endedAt: local(7, 5), approvals: retired }}
      again={vi.fn()}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Not answered before the reply was cut off' }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'You stopped before answering' })).toBeNull();
});

test('several slips retired by Stop fold above the stopped reply in call order, and an answered one stays where the Run waited', async () => {
  const topic: ExchangeApproval = {
    ...rename,
    id: 'a3',
    toolCallId: 'call-3',
    toolName: 'create_topic',
    request: `Create the Topic “${isolate('Picnics')}”?`,
    afterReplies: 2,
  };
  render(
    <Reply
      identity={identity}
      entry={{
        ...waiting,
        status: 'stopped',
        endedAt: local(7, 5),
        approvals: [
          { ...move, state: 'approved', answeredAt: local(7, 3) },
          { ...rename, afterReplies: 2, state: 'retired' },
          { ...topic, state: 'retired' },
        ],
        replies: ['I’ll move it once you say so.', 'Moved. Now the title and the Topic.'],
      }}
    />,
  );

  const [first, second] = screen.getAllByRole('button', { name: 'You stopped before answering' });
  const byline = screen.getByRole('button', { name: /Stopped by you after/ });
  const answered = screen.getByRole('button', { name: 'You approved move_thread at 07:03' });
  const before = screen.getByText('I’ll move it once you say so.');
  const after = screen.getByText('Moved. Now the title and the Topic.');
  const inOrder = [first, second, byline, before, answered, after];
  for (const [index, node] of inOrder.slice(1).entries()) {
    expect(
      inOrder[index].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
  // The first retired fold is the first call the Run made after the answered one.
  await userEvent.setup().click(first);
  expect(screen.getByText(rename.request)).toBeTruthy();
});

test('the status line of a waiting Thread shows the lamp and the waiting phrase in ink', () => {
  render(<Status entry={waiting} phrase="Needs your nod" />);

  const status = screen.getByText('Needs your nod');
  expect(status.getAttribute('data-needs')).toBe('true');
  expect(status.querySelector('.lamp')).toBeTruthy();
});

// A Run that waited three hours for the owner, then worked for seconds more.
const at = (hour: number, minute: number, second: number) =>
  new Date(2026, 11, 14, hour, minute, second).toISOString();
const waited = (approval: ExchangeApproval, from: string, to: string): ExchangeApproval => ({
  ...approval,
  requestedAt: from,
  state: 'approved',
  answeredAt: to,
  waitedMs: Date.parse(to) - Date.parse(from),
});

test('while a Run continues after a long wait, its row counts from the continuation', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at(10, 0, 12)));
  try {
    expect(
      outcome({
        ...waiting,
        startedAt: at(7, 0, 0),
        status: 'thinking',
        approvals: [waited(move, at(7, 0, 5), at(10, 0, 5))],
      }),
    ).toBe('Thinking, 7s');
  } finally {
    vi.useRealTimers();
  }
});

test('a reply that waited for the owner is said to have taken only the time the Agent worked', () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...waiting,
        status: 'completed',
        startedAt: at(7, 0, 0),
        endedAt: at(10, 0, 15),
        // Two Approvals answered during the same wait count that wait once.
        approvals: [
          waited(move, at(7, 0, 5), at(9, 0, 0)),
          waited(rename, at(7, 0, 6), at(10, 0, 5)),
        ],
      }}
    />,
  );

  expect(screen.getByRole('button', { name: /^Replied in 15s/ })).toBeTruthy();
});

test('a reply that waited and then continued after a restart is timed by its work since the restart', () => {
  const inForce = {
    sections: { identity: 'a', instructions: 'b', model: 'c', phrases: 'd' },
    model: { provider: 'Default', model: 'm' },
    serverVersion: '0',
  };
  const events: ReadonlyArray<[string, OdinEvent]> = [
    ['07:00:00', { _tag: 'ThreadOpened', threadId: 't1', agentName: 'Mira' }],
    [
      '07:00:00',
      {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i1',
        principal: { kind: 'owner' },
        input: { kind: 'chat', text: 'File this Thread under Fleet.', attachments: [] },
      },
    ],
    ['07:00:00', { _tag: 'RunStarted', threadId: 't1', runId: 'r1', inputId: 'i1', inForce }],
    [
      '07:01:00',
      {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'move_thread', arguments: '{}' }],
      },
    ],
    [
      '07:01:00',
      {
        _tag: 'ApprovalRequested',
        threadId: 't1',
        runId: 'r1',
        approvalId: 'a1',
        toolCallId: 'call-1',
        toolName: 'move_thread',
        text: { request: move.request, approve: move.approve, deny: move.deny },
        why: move.why,
      },
    ],
    ['07:01:00', { _tag: 'RunWaiting', threadId: 't1', runId: 'r1' }],
    [
      '08:01:00',
      {
        _tag: 'ApprovalAnswered',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        approvalId: 'a1',
        toolCallId: 'call-1',
        answer: 'approved',
        principal: { kind: 'owner' },
        waitedMs: 3_600_000,
      },
    ],
    [
      '08:01:00',
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        liveOutputId: 'o2',
        inForce,
        cause: 'answer',
      },
    ],
    [
      '08:02:00',
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        liveOutputId: 'o3',
        inForce,
        cause: 'restart',
      },
    ],
    ['08:03:00', { _tag: 'RunCompleted', threadId: 't1', runId: 'r1' }],
  ];
  const view = chatViewOf(
    events.map(([time, event], index) => ({
      sequence: index + 1,
      eventId: `e${index + 1}`,
      streamId: 'thread:t1',
      streamVersion: index + 1,
      recordedAt: `2026-12-12T${time}.000Z`,
      event,
    })),
    't1',
    [],
    new Map(),
    new Map(),
  );
  const entry = view.transcript[0];
  if (entry === undefined || !('runId' in entry)) {
    throw new Error('The view has no Run');
  }

  render(<Reply identity={identity} entry={entry} />);

  expect(screen.getByRole('button', { name: /^Replied in 1m, after a restart/ })).toBeTruthy();
});

test('a reply stopped while it waited leaves the wait out of “Stopped by you after”', () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...waiting,
        status: 'stopped',
        startedAt: at(7, 0, 0),
        endedAt: at(10, 0, 0),
        approvals: [{ ...move, requestedAt: at(7, 0, 5), state: 'retired' }],
      }}
    />,
  );

  expect(screen.getByRole('button', { name: /^Stopped by you after 5s/ })).toBeTruthy();
});

const stylesheets = join(import.meta.dirname, '../src/components/chat');
/** A stylesheet of the chat page without its `@import`, `@apply` and `@layer` lines. */
const ownRules = (file: string) =>
  readFileSync(join(stylesheets, file), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*@(import|apply|layer)\b/.test(line))
    .join('\n');

/**
 * Applies approval.css and then chat.css, in the order chat.css imports them,
 * with each token a value the computed style can be compared with.
 */
function applyChatStyles() {
  const style = document.createElement('style');
  style.textContent = [
    ':root { --text-sm: 13.5px; --text-base: 15px; --color-ink: rgb(1, 1, 1);',
    '--color-ink-muted: rgb(2, 2, 2); --color-raised: rgb(3, 3, 3); --color-fold: rgb(4, 4, 4);',
    '--radius-sm: 12px; --radius-lg: 24px; --font-mono: mono; }',
    ownRules('approval.css'),
    ownRules('chat.css'),
  ].join('\n');
  document.head.append(style);
  return () => style.remove();
}

test('an opened Approval fold in a reply is set as the content the owner opened, while the reply’s details stay quiet with each tool’s name in a chip', async () => {
  const removeStyles = applyChatStyles();
  try {
    render(
      <Reply
        identity={identity}
        entry={{
          ...waiting,
          status: 'completed',
          endedAt: local(7, 5),
          approvals: [{ ...move, state: 'approved', answeredAt: local(7, 3) }],
          toolCalls: [{ id: 'call-0', name: 'search_threads', outcome: 'not-run' }],
        }}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'You approved move_thread at 07:03' }));
    await user.click(screen.getByRole('button', { name: /Replied in/ }));

    const opened = screen.getByText(move.request).closest('.details')!;
    expect(opened.closest('.reply')).toBeTruthy();
    const body = getComputedStyle(opened);
    expect([body.paddingTop, body.paddingLeft, body.fontSize, body.color]).toEqual([
      '22px',
      '24px',
      '15px',
      'rgb(1, 1, 1)',
    ]);
    const tool = screen.getByText('search_threads');
    const details = getComputedStyle(tool.closest('.details')!);
    expect([details.paddingTop, details.paddingLeft, details.fontSize, details.color]).toEqual([
      '12px',
      '18px',
      '13.5px',
      'rgb(2, 2, 2)',
    ]);
    const chip = getComputedStyle(tool);
    expect([chip.backgroundColor, chip.paddingLeft]).toEqual(['rgb(3, 3, 3)', '7px']);
  } finally {
    removeStyles();
  }
});
