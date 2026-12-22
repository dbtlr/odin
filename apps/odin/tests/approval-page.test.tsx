// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { ExchangeApproval } from '@odin/core';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vite-plus/test';
import { openChat } from './chat-fixture.tsx';
import { setupPopups } from './popup-fixture.ts';

// The chat page with a Run that waits for the owner's Approval: the slip in
// the transcript, the row in Needs you and its Answer action, the composer's
// note, and an answer given here or on another device.

beforeAll(setupPopups);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 14, 7, 5));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const local = (hour: number, minute: number) => new Date(2026, 11, 14, hour, minute).toISOString();

const move: ExchangeApproval = {
  id: 'a1',
  toolCallId: 'call-1',
  toolName: 'move_thread',
  request: 'Move “Plan the picnic” to Fleet?',
  approve: 'Move it',
  deny: 'Leave it',
  why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  requestedAt: local(7, 2),
  afterReplies: 0,
  state: 'waiting',
};
const rename: ExchangeApproval = {
  ...move,
  id: 'a2',
  toolCallId: 'call-2',
  toolName: 'rename_thread',
  request: 'Rename this Thread to “Picnic”?',
  approve: 'Rename it',
  deny: 'Keep the title',
};

interface Thread {
  readonly threadId: string;
  readonly title: string;
  status: string;
  liveOutput?: string;
  approvals?: ReadonlyArray<ExchangeApproval>;
  replies?: ReadonlyArray<string>;
}

function exchange(thread: Thread) {
  return {
    inputId: 'i-' + thread.threadId,
    text: thread.title,
    attachments: [],
    runId: 'r-' + thread.threadId,
    liveOutput: thread.liveOutput ?? 'r-' + thread.threadId,
    startedAt: local(7, 2),
    endedAt: thread.status === 'completed' ? local(7, 4) : undefined,
    status: thread.status,
    approvals: thread.approvals,
  };
}

interface Server {
  readonly threads: Map<string, Thread>;
  readonly answers: Array<unknown>;
  readonly joined: Array<string>;
  readonly threadReads: () => number;
}

/**
 * A loopback /api: GET /api/threads answers the Threads, POST
 * /api/chat/approval records the answer with `onAnswer`, and following a live
 * output answers `live`'s events.
 */
function serve(
  threads: ReadonlyArray<Thread>,
  {
    onAnswer,
    onJoin,
    live = [],
  }: {
    onAnswer?: (body: { threadId: string; approvalId: string; answer: string }) => Response;
    /** Runs as a live output is served, as the server records what it streamed. */
    onJoin?: (liveOutput: string) => void;
    /** The events of each live output, or of the one named. */
    live?: ReadonlyArray<unknown> | ((liveOutput: string) => ReadonlyArray<unknown>);
  } = {},
): Server {
  const state = new Map(threads.map((thread) => [thread.threadId, { ...thread }]));
  const answers: Array<unknown> = [];
  const joined: Array<string> = [];
  let reads = 0;
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input, 'http://odin');
    if (url.pathname === '/api/chat/approval') {
      const body = JSON.parse(String(init?.body));
      answers.push(body);
      return onAnswer ? onAnswer(body) : Response.json({ activeRun: null });
    }
    if (url.pathname === '/api/chat') {
      const liveOutput = url.searchParams.get('runId') ?? '';
      joined.push(liveOutput);
      onJoin?.(liveOutput);
      const events = (typeof live === 'function' ? live(liveOutput) : live).map(
        (event, index) => `id: ${index}\ndata: ${JSON.stringify(event)}\n\n`,
      );
      return new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } });
    }
    reads += 1;
    const selected = state.get(url.searchParams.get('threadId') ?? '');
    return Response.json({
      topics: [],
      threads: [...state.values()].map((thread) => ({
        threadId: thread.threadId,
        topicId: null,
        pinned: false,
        settledAt: null,
        title: thread.title,
        titleFromAttachment: false,
        activityAt: local(7, 2),
        latest: exchange(thread),
      })),
      transcript: selected
        ? [{ ...exchange(selected), replies: selected.replies ?? [], toolCalls: [] }]
        : [],
    });
  });
  return { threads: state, answers, joined, threadReads: () => reads };
}

const picnic: Thread = {
  threadId: 'one',
  title: 'Plan the picnic',
  status: 'waiting',
  approvals: [move],
};
const other: Thread = { threadId: 'two', title: 'Fleet restarts', status: 'completed' };
const list = () => screen.getByRole('navigation', { name: 'Threads' });
const slipIn = (element: HTMLElement) =>
  within(element).getByRole('region', { name: /Needs your approval/ });

test('the Thread joins Needs you with the waiting phrase and the lamp, and Answer opens its slip in a popover', async () => {
  serve([picnic, other]);
  const { user } = await openChat({ url: '/chat?thread=two' });

  const needs = (await screen.findByRole('heading', { name: 'Needs you' })).closest('section')!;
  const row = within(needs).getByRole('link', { name: /Plan the picnic/ });
  expect(row.textContent).toContain('Needs your approval');
  expect(row.querySelector('.lamp')).toBeTruthy();
  const pill = within(needs).getByRole('button', { name: 'Answer in Plan the picnic' });
  expect(pill.getAttribute('aria-expanded')).toBe('false');

  await user.click(pill);

  const popover = await screen.findByRole('dialog', { name: 'Needs your approval' });
  expect(pill.getAttribute('aria-expanded')).toBe('true');
  expect(within(popover).getByText(move.request)).toBeTruthy();
  expect(popover.contains(document.activeElement)).toBe(true);
  expect(screen.getByRole('heading', { level: 1, name: 'Fleet restarts' })).toBeTruthy();

  await user.keyboard('{Escape}');

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(pill.getAttribute('aria-expanded')).toBe('false');
  await waitFor(() => expect(document.activeElement).toBe(pill));
});

test('answering from the row sends the answer, closes the popover, and moves focus to the row once it leaves Needs you', async () => {
  const server = serve([picnic, other], {
    onAnswer: () => {
      server.threads.set('one', {
        ...picnic,
        status: 'thinking',
        liveOutput: 'o2',
        approvals: [{ ...move, state: 'approved', answeredAt: local(7, 5) }],
      });
      return Response.json({ activeRun: { runId: 'o2', run: 'r-one' } });
    },
  });
  const { user } = await openChat({ url: '/chat?thread=two' });

  await user.click(await screen.findByRole('button', { name: 'Answer in Plan the picnic' }));
  await user.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Move it' }),
  );

  expect(server.answers).toEqual([{ threadId: 'one', approvalId: 'a1', answer: 'approved' }]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Needs you' })).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(list()).getByRole('link', { name: /Plan the picnic/ }),
    ),
  );
});

test('on a phone, Answer opens the same slip in a bottom sheet with its buttons', async () => {
  const server = serve([picnic, other]);
  const { user } = await openChat({ url: '/chat', phone: true });

  await user.click(await screen.findByRole('button', { name: 'Answer in Plan the picnic' }));

  const sheet = await screen.findByRole('dialog', { name: 'Needs your approval' });
  expect(sheet.className).toContain('slip-sheet');
  expect(slipIn(sheet)).toBeTruthy();
  expect(sheet.contains(document.activeElement)).toBe(true);
  await user.click(within(sheet).getByRole('button', { name: 'Leave it' }));
  expect(server.answers).toEqual([{ threadId: 'one', approvalId: 'a1', answer: 'declined' }]);
});

test('a request that leaves something out shows its complete arguments, in the Thread and from the row', async () => {
  const cut: ExchangeApproval = {
    ...move,
    toolName: 'mail_send',
    request: 'Let mail run send with to “sam@example.com” and 6 more arguments?',
    question: 'Let mail run send?',
    arguments: '{"to":"sam@example.com","bcc":"everyone@example.com"}',
  };
  serve([{ ...picnic, approvals: [cut] }]);
  const { user } = await openChat({ url: '/chat?thread=one' });
  expect(await screen.findByText('Let mail run send?')).toBeTruthy();
  expect(screen.getByText('everyone@example.com')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Answer in Plan the picnic' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('everyone@example.com')).toBeTruthy();
});

test('the count discs count a Thread that waits for an Approval', async () => {
  serve([picnic, other]);
  await openChat({ url: '/chat?thread=two', phone: true });

  expect(await screen.findByRole('button', { name: 'Threads, 1 need you' })).toBeTruthy();
});

test('in the open Thread, the slip waits in the transcript, the composer says so, and Stop is offered', async () => {
  serve([picnic]);
  await openChat();

  const slip = await screen.findByRole('region', { name: /Needs your approval/ });
  expect(within(slip).getByRole('button', { name: 'Move it' })).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Message Mira' }).getAttribute('placeholder')).toBe(
    'Mira is waiting for your answer above. You can send when the reply finishes.',
  );
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  expect(screen.getAllByText('Waiting for you').length).toBeGreaterThan(0);
});

test('answering in the transcript follows the live output the answer names, and the slip folds', async () => {
  const server = serve([{ ...picnic, replies: [] }], {
    onAnswer: () => {
      server.threads.set('one', {
        ...picnic,
        status: 'thinking',
        liveOutput: 'o2',
        approvals: [{ ...move, state: 'approved', answeredAt: local(7, 5) }],
      });
      return Response.json({ activeRun: { runId: 'o2', run: 'r-one' } });
    },
    live: [
      { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant', timestamp: 0 },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Moved it.', timestamp: 0 },
    ],
  });
  const { user } = await openChat();

  await user.click(await screen.findByRole('button', { name: 'Move it' }));

  expect(await screen.findByText('Moved it.')).toBeTruthy();
  expect(server.joined).toContain('o2');
  const fold = await screen.findByRole('button', { name: 'You approved move_thread at 07:05' });
  await waitFor(() => expect(document.activeElement).toBe(fold));
});

test('a refused answer keeps the slip and shows the server’s sentence', async () => {
  const sentence = 'Run r-one is no longer waiting for this Approval: it stopped.';
  serve([picnic], { onAnswer: () => Response.json({ error: sentence }, { status: 409 }) });
  const { user } = await openChat();

  await user.click(await screen.findByRole('button', { name: 'Move it' }));

  expect((await screen.findByRole('alert')).textContent).toContain(sentence);
  expect(screen.getByRole('region', { name: /Needs your approval/ })).toBeTruthy();
});

test('several Approvals stack in call order, and Answer opens the oldest unanswered one', async () => {
  serve([
    { ...picnic, approvals: [{ ...move, state: 'approved', answeredAt: local(7, 3) }, rename] },
    other,
  ]);
  const { user } = await openChat();

  const fold = await screen.findByRole('button', { name: 'You approved move_thread at 07:03' });
  const slip = screen.getByRole('region', { name: /Needs your approval/ });
  expect(fold.compareDocumentPosition(slip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Answer in Plan the picnic' }));

  const popover = await screen.findByRole('dialog');
  expect(within(popover).getByText(rename.request)).toBeTruthy();
});

test('when another device answers, the slip folds here on the next refresh and the open popover closes', async () => {
  const server = serve([picnic, other]);
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Answer in Plan the picnic' }));
  await screen.findByRole('dialog');

  server.threads.set('one', {
    ...picnic,
    status: 'completed',
    approvals: [{ ...move, state: 'declined', answeredAt: local(7, 4) }],
  });
  window.dispatchEvent(new Event('focus'));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(
    await screen.findByRole('button', { name: 'You declined move_thread at 07:04' }),
  ).toBeTruthy();
  expect(screen.queryByRole('region', { name: /Needs your approval/ })).toBeNull();
});

test('a live output that ends with the waiting notice shows the Run waiting, never failed', async () => {
  const server: Server = serve([{ ...picnic, status: 'thinking', approvals: undefined }], {
    onJoin: () => server.threads.set('one', { ...picnic, replies: ['Let me file it.'] }),
    live: [
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant', timestamp: 0 },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me file it.', timestamp: 0 },
      {
        type: 'CUSTOM',
        name: 'odin.run-waiting',
        value: { runId: 'r-one', approvals: ['a1'] },
        timestamp: 0,
      },
    ],
  });
  await openChat();

  // Sooner than the list's own refresh: the notice makes the page read the view again.
  expect(await screen.findByRole('region', { name: /Needs your approval/ })).toBeTruthy();
  expect(screen.getByText('Let me file it.')).toBeTruthy();
  expect(server.threadReads()).toBeLessThanOrEqual(3);
  expect(screen.queryByText(/Reply failed/)).toBeNull();
  expect(server.joined).toEqual(['r-one']);
});

const topic: ExchangeApproval = {
  ...move,
  id: 'a3',
  toolCallId: 'call-3',
  toolName: 'create_topic',
  request: 'Create the Topic “Picnics”?',
  approve: 'Create it',
  deny: 'Don’t create it',
  afterReplies: 2,
};
const approved = (approval: ExchangeApproval) => ({
  ...approval,
  state: 'approved' as const,
  answeredAt: local(7, 5),
});
/** What the Run says in each live output after an answer. */
const said = new Map([
  ['o2', 'Now the title.'],
  ['o3', 'And the Topic.'],
]);
const reply = () => document.querySelector<HTMLElement>('.reply')!;

/** Waits until the slip with `approve` shows, then checks each text shows once and the reply waits. */
async function waitsWith(approve: string, ...texts: ReadonlyArray<string>) {
  await screen.findByRole('button', { name: approve });
  window.dispatchEvent(new Event('focus'));
  await waitFor(() => {
    for (const text of texts) {
      expect(screen.getAllByText(text)).toHaveLength(1);
    }
    expect(reply().querySelector('.prose[data-live="true"]')).toBeNull();
    expect(reply().querySelector('.by-status')?.textContent).toContain('Waiting for you');
  });
}

test('after an answer, a Run that writes text and waits again shows that text once, where it waited, and its byline waits', async () => {
  const server: Server = serve([{ ...picnic, replies: [] }], {
    onAnswer: ({ approvalId }) => {
      const liveOutput = approvalId === 'a1' ? 'o2' : 'o3';
      server.threads.set('one', {
        ...server.threads.get('one')!,
        status: 'thinking',
        liveOutput,
        approvals: server.threads
          .get('one')!
          .approvals?.map((approval) =>
            approval.id === approvalId ? approved(approval) : approval,
          ),
      });
      return Response.json({ activeRun: { runId: liveOutput, run: 'r-one' } });
    },
    // As the server records it: the text, then the next Approval, where the Run waits.
    onJoin: (liveOutput) => {
      const thread = server.threads.get('one')!;
      server.threads.set('one', {
        ...thread,
        status: 'waiting',
        replies: [...(thread.replies ?? []), said.get(liveOutput) ?? ''],
        approvals: [
          ...(thread.approvals ?? []),
          liveOutput === 'o2' ? { ...rename, afterReplies: 1 } : topic,
        ],
      });
    },
    live: (liveOutput) => [
      { type: 'TEXT_MESSAGE_START', messageId: liveOutput, role: 'assistant', timestamp: 0 },
      {
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: liveOutput,
        delta: said.get(liveOutput),
        timestamp: 0,
      },
      {
        type: 'CUSTOM',
        name: 'odin.run-waiting',
        value: { runId: 'r-one', approvals: [] },
        timestamp: 0,
      },
    ],
  });
  const { user } = await openChat();

  await user.click(await screen.findByRole('button', { name: 'Move it' }));
  await waitsWith('Rename it', 'Now the title.');
  const [first] = screen.getAllByText('Now the title.');
  const slip = screen.getByRole('region', { name: /Needs your approval/ });
  expect(first.compareDocumentPosition(slip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Rename it' }));
  await waitsWith('Create it', 'Now the title.', 'And the Topic.');
  expect(server.joined).toEqual(['o2', 'o3']);
});
