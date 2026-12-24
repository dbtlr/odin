// @vitest-environment jsdom
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { outcome, Status } from '../src/components/chat/status.tsx';
import { Reply } from '../src/components/chat/transcript.tsx';
afterEach(cleanup);
const identity = { name: 'Mira', initial: 'M', avatarUrl: undefined };
const entry = {
  inputId: 'i',
  attachments: [],
  runId: 'r',
  liveOutput: 'r',
  text: 'Follow-up',
  startedAt: '2026-12-12T11:00:00Z',
  endedAt: '2026-12-12T11:00:14Z',
  replies: ['First part'],
  toolCalls: [],
  status: 'stopped' as const,
};
test('a stopped reply keeps its text and offers Send again only while latest', async () => {
  const again = vi.fn();
  const view = render(<Reply identity={identity} entry={entry} again={again} />);
  expect(screen.getByText('First part')).toBeTruthy();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Send again' }));
  expect(again).toHaveBeenCalledOnce();
  view.rerender(<Reply identity={identity} entry={entry} />);
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
});
test('a bulleted list in a reply keeps its list role, and a numbered one keeps its markers', () => {
  render(
    <Reply
      identity={identity}
      entry={{ ...entry, replies: ['- one\n- two\n\nThen:\n\n3. three\n4. four'] }}
    />,
  );
  const [bulleted, numbered] = screen.getAllByRole('list');
  expect(bulleted.getAttribute('role')).toBe('list');
  expect(bulleted.textContent).toContain('one');
  expect(numbered.getAttribute('start')).toBe('3');
});
test('a failed retry opens to its reason, with no stale partial reply', () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...entry,
        status: 'failed',
        restartedAt: entry.startedAt,
        replies: [],
        reason: 'Set the model key.',
      }}
      again={vi.fn()}
    />,
  );
  expect(screen.getByText('Set the model key.')).toBeTruthy();
  expect(screen.getByRole('button', { name: /Reply failed/ }).getAttribute('aria-expanded')).toBe(
    'true',
  );
});

test('a reply that followed a restart lists the restart, the continuation and the end in order', async () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...entry,
        status: 'completed',
        restartedAt: '2026-12-12T11:30:00Z',
        startedAt: '2026-12-12T11:30:00Z',
        endedAt: '2026-12-12T11:30:14Z',
      }}
    />,
  );
  const fold = screen.getByRole('button', { name: /Replied in/ });
  expect(fold.textContent).toBe('Replied in 14s, after a restart');
  await userEvent.setup().click(fold);
  expect(
    [...document.querySelectorAll('li')].map((line) => line.textContent?.split(' at ')[0]),
  ).toEqual(['Server restarted', 'Continued', 'Finished']);
});

test('an open failure folds when a later Input replaces it as latest', () => {
  const failed = {
    ...entry,
    status: 'failed' as const,
    replies: [],
    reason: 'The model was unavailable.',
  };
  const view = render(<Reply identity={identity} entry={failed} again={vi.fn()} />);
  view.rerender(<Reply identity={identity} entry={failed} />);
  expect(screen.getByRole('button', { name: /Reply failed/ }).getAttribute('aria-expanded')).toBe(
    'false',
  );
});

test("a reply's details list each tool call it made, with its outcome and time", async () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...entry,
        status: 'completed',
        toolCalls: [
          {
            id: 'c1',
            name: 'lookup_word',
            startedAt: '2026-12-12T11:00:02Z',
            endedAt: '2026-12-12T11:00:05Z',
            outcome: 'returned',
            durationMs: 3200,
          },
          {
            id: 'c2',
            name: 'forget_word',
            endedAt: '2026-12-12T11:00:05Z',
            outcome: 'failed',
            durationMs: null,
          },
          {
            id: 'c3',
            name: 'send_note',
            startedAt: '2026-12-12T11:00:06Z',
            endedAt: '2026-12-12T11:00:09Z',
            outcome: 'cut-off',
            durationMs: null,
          },
        ],
      }}
    />,
  );
  await userEvent.setup().click(screen.getByRole('button', { name: /Replied in/ }));
  const lines = screen.getAllByRole('listitem').map((item) => item.textContent);
  expect(lines).toEqual([
    `Started at ${clockOf('2026-12-12T11:00:00Z')}`,
    `Ran lookup_word at ${clockOf('2026-12-12T11:00:02Z')} in 3s`,
    `forget_word failed at ${clockOf('2026-12-12T11:00:05Z')}`,
    `send_note was cut off at ${clockOf('2026-12-12T11:00:06Z')}; its outcome is unknown`,
    `Finished at ${clockOf('2026-12-12T11:00:14Z')}`,
  ]);
  expect(screen.getByText('lookup_word').tagName).toBe('CODE');
});

function clockOf(iso: string) {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

test('a Run that waits for the owner shows Waiting for you, never a failure, and offers no Send again', () => {
  render(
    <Reply
      identity={identity}
      entry={{ ...entry, status: 'waiting', endedAt: undefined, replies: [] }}
      again={vi.fn()}
    />,
  );
  expect(screen.getByText('Waiting for you')).toBeTruthy();
  expect(screen.queryByText(/failed/i)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
});

test('the status line says a waiting Run waits for the owner, and a list row names the slip’s kind', () => {
  const waiting = { ...entry, status: 'waiting' as const, endedAt: undefined };
  render(<Status entry={waiting} />);
  expect(screen.getByText('Waiting for you')).toBeTruthy();
  expect(outcome(waiting)).toBe('Needs your approval');
});

test('a returned filing tool’s line says what it changed after a colon, keeping the server’s isolated title', async () => {
  const title = '\u2068Fleet restart plan\u2069';
  render(
    <Reply
      identity={identity}
      entry={{
        ...entry,
        status: 'completed',
        toolCalls: [
          {
            id: 'c1',
            name: 'rename_thread',
            startedAt: '2026-12-12T11:00:02Z',
            endedAt: '2026-12-12T11:00:03Z',
            outcome: 'returned',
            durationMs: 1000,
            change: `Renamed this Thread to “${title}”`,
          },
        ],
      }}
    />,
  );
  await userEvent.setup().click(screen.getByRole('button', { name: /Replied in/ }));
  const line = screen.getAllByRole('listitem')[1];
  expect(line?.textContent).toBe(
    `Ran rename_thread at ${clockOf('2026-12-12T11:00:02Z')} in 1s: Renamed this Thread to “${title}”`,
  );
});

test('a tool line with no change has no colon', async () => {
  render(
    <Reply
      identity={identity}
      entry={{
        ...entry,
        status: 'completed',
        toolCalls: [
          {
            id: 'c1',
            name: 'rename_thread',
            startedAt: '2026-12-12T11:00:02Z',
            endedAt: '2026-12-12T11:00:03Z',
            outcome: 'returned',
            durationMs: 1000,
          },
        ],
      }}
    />,
  );
  await userEvent.setup().click(screen.getByRole('button', { name: /Replied in/ }));
  expect(screen.getAllByRole('listitem')[1]?.textContent).toBe(
    `Ran rename_thread at ${clockOf('2026-12-12T11:00:02Z')} in 1s`,
  );
});

test('a working brief is only visible in the reply details, at the time it was written', async () => {
  const summary = 'Check <em>Monday</em>.\nKeep Friday free.';
  render(
    <Reply
      identity={identity}
      entry={{
        ...entry,
        status: 'completed',
        toolCalls: [
          { id: 'a', name: 'search_history', startedAt: entry.startedAt, outcome: 'returned' },
          { id: 'b', name: 'read_thread', startedAt: entry.startedAt, outcome: 'returned' },
        ],
        compactions: [{ at: entry.startedAt, summary, afterTools: 1 }],
      }}
    />,
  );
  const fold = screen.getByRole('button', { name: /Replied in/ });
  expect(screen.queryByText('Working brief')).toBeNull();
  await userEvent.setup().click(fold);
  const lines = screen.getAllByRole('listitem').map((li) => li.textContent);
  expect(lines).toEqual([
    expect.stringContaining('Started'),
    expect.stringContaining('search_history'),
    expect.stringContaining(summary),
    expect.stringContaining('read_thread'),
    expect.stringContaining('Finished'),
  ]);
  expect(screen.getByText('Working brief')).toBeTruthy();
  expect(document.querySelector('em')).toBeNull();
});

const unfinished = [
  { status: 'failed', reason: 'The model was unavailable.', why: 'The model was unavailable.' },
  { status: 'cut-off', reason: undefined, why: /Send your message again to get the reply/ },
] as const;

test.each(unfinished)(
  'a $status reply shows the working brief its Run committed, between the reason and Send again',
  ({ status, reason, why }) => {
    const summary = 'Check <em>Monday</em>.\nKeep Friday free.';
    const at = '2026-12-12T11:00:05Z';
    render(
      <Reply
        identity={identity}
        entry={{
          ...entry,
          status,
          ...(reason && { reason }),
          replies: [],
          compactions: [{ at, summary, afterTools: 0 }],
        }}
        again={vi.fn()}
      />,
    );
    const line = screen.getByRole('listitem');
    expect(line.textContent).toBe(
      `Summarized earlier messages at ${clockOf(at)}Working brief${summary}`,
    );
    expect(document.querySelector('em')).toBeNull();
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(screen.getByText(why).compareDocumentPosition(line) & follows).toBeTruthy();
    const again = screen.getByRole('button', { name: 'Send again' });
    expect(line.compareDocumentPosition(again) & follows).toBeTruthy();
  },
);

test.each(unfinished)(
  'a $status reply whose Run committed no working brief shows none',
  ({ status, reason, why }) => {
    render(
      <Reply
        identity={identity}
        entry={{ ...entry, status, ...(reason && { reason }), replies: [] }}
        again={vi.fn()}
      />,
    );
    expect(screen.getByText(why)).toBeTruthy();
    expect(screen.queryByText(/Summarized earlier messages/)).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  },
);
