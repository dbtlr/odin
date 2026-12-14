// @vitest-environment jsdom
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vite-plus/test';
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
