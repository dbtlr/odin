// @vitest-environment jsdom
import { within, screen, waitFor, cleanup } from '@testing-library/react';
import { setupPopups } from './popup-fixture.ts';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vite-plus/test';
import { openChat } from './chat-fixture.tsx';
import { Schema } from 'effect';

beforeAll(setupPopups);
beforeEach(() => {
  // Monday 14 December 2026, 15:00 local time. Only Date is faked, so timers still run.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 14, 15, 0));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const local = (day: number, hour: number, minute: number, month = 11) =>
  new Date(2026, month, day, hour, minute).toISOString();

function exchange(id: string, status: string, text: string) {
  return {
    status,
    runId: 'r-' + id,
    liveOutput: 'r-' + id,
    text,
    attachments: [],
    inputId: 'i-' + id,
    startedAt: local(14, 9, 0),
    endedAt: status === 'thinking' ? undefined : local(14, 9, 1),
  };
}
interface Row {
  readonly threadId: string;
  readonly title: string;
  readonly status: string;
  readonly topicId?: string;
  readonly pinned?: boolean;
  readonly settledAt?: string;
  readonly autoSettledSequence?: number;
}
const listed: ReadonlyArray<Row> = [
  { threadId: 'one', title: 'First question', status: 'completed', topicId: 'fleet' },
  { threadId: 'two', title: 'Second question', status: 'stopped' },
];
const settled: ReadonlyArray<Row> = [
  {
    threadId: 'three',
    title: 'Third question',
    status: 'completed',
    topicId: 'fleet',
    pinned: true,
    settledAt: local(14, 7, 16),
  },
  { threadId: 'four', title: 'Fourth question', status: 'failed', settledAt: local(13, 18, 2) },
  { threadId: 'five', title: 'Fifth question', status: 'completed', settledAt: local(10, 8, 0) },
  {
    threadId: 'six',
    title: 'Sixth question',
    status: 'stopped',
    settledAt: local(20, 8, 0, 10),
  },
];

const decodePost = Schema.decodeUnknownSync(
  Schema.Struct({
    action: Schema.optional(Schema.String),
    threadId: Schema.String,
    autoSettledSequence: Schema.optional(Schema.Number),
  }),
);

// A loopback /api server: GET answers the current rows, POST settles or returns.
function serve(
  rows: ReadonlyArray<Row>,
  {
    refuse,
    refuseChat,
    onChat,
  }: { refuse?: string; refuseChat?: string; onChat?: (threadId: string) => void } = {},
) {
  const state = new Map(rows.map((row) => [row.threadId, row]));
  const posts: Array<unknown> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = decodePost(JSON.parse(String(init.body)));
      posts.push(body);
      if (refuse) {
        return Response.json({ error: refuse }, { status: 409 });
      }
      if (refuseChat && url === '/api/chat') {
        return Response.json({ error: refuseChat }, { status: 500 });
      }
      const row = state.get(body.threadId);
      if (row && url === '/api/chat') {
        onChat?.(body.threadId);
        state.set(body.threadId, { ...row, settledAt: undefined, autoSettledSequence: undefined });
      } else if (row && body.action === 'settle') {
        state.set(body.threadId, { ...row, settledAt: new Date().toISOString() });
      } else if (
        row &&
        body.action === 'return' &&
        (body.autoSettledSequence === undefined ||
          body.autoSettledSequence === row.autoSettledSequence)
      ) {
        state.set(body.threadId, { ...row, settledAt: undefined, autoSettledSequence: undefined });
      }
      return Response.json({});
    }
    const selected = new URL(url, 'http://odin').searchParams.get('threadId');
    const open = selected ? state.get(selected) : undefined;
    return Response.json({
      topics: [{ id: 'fleet', name: 'Fleet', revision: 'r', members: 2 }],
      threads: [...state.values()].map((row) => ({
        threadId: row.threadId,
        topicId: row.topicId ?? null,
        pinned: row.pinned ?? false,
        settledAt: row.settledAt ?? null,
        autoSettledSequence: row.autoSettledSequence,
        title: row.title,
        titleFromAttachment: false,
        activityAt: local(14, 9, 1),
        latest: exchange(row.threadId, row.status, row.title),
      })),
      transcript: open
        ? [{ ...exchange(open.threadId, open.status, open.title), replies: ['An answer'] }]
        : [],
    });
  });
  return { posts, state };
}
const list = () => screen.getByRole('navigation', { name: 'Threads' });
const menu = () => screen.findByRole('dialog');

test('settled Threads leave the groups and the Needs you counts, and the Settled entry counts them', async () => {
  serve([...listed, ...settled]);
  const { user } = await openChat();
  await screen.findByRole('heading', { name: 'Needs you' });
  expect(
    within(list())
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual([
    expect.stringContaining('Second question'),
    expect.stringContaining('First question'),
  ]);
  const entry = screen.getByRole('link', { name: /^Settled/ });
  expect(entry.textContent).toContain('4');
  await user.click(screen.getByRole('button', { name: 'All Threads' }));
  expect((await screen.findByRole('button', { name: 'Show Fleet' })).textContent).toContain('1');
  await user.click(screen.getByRole('button', { name: 'Manage Fleet' }));
  await user.click(await screen.findByRole('button', { name: 'Remove Topic' }));
  expect(screen.getByText(/2 Threads will move to Unfiled/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Keep Fleet' }));
  await user.click(screen.getByRole('button', { name: 'All Threads' }));
  await user.click(await screen.findByRole('button', { name: 'Show Fleet' }));
  expect(screen.getByRole('button', { name: 'All Threads, 1 need you' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /^Settled/ }).textContent).toContain('4');
});

test('the Settled entry is hidden while nothing is settled', async () => {
  serve(listed);
  await openChat();
  await screen.findByRole('heading', { name: 'Needs you' });
  expect(screen.queryByRole('link', { name: /^Settled/ })).toBeNull();
});

test('Settle Thread settles the open Thread, the note names it, and Undo returns it to its row', async () => {
  const { posts } = serve(listed);
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  const items = within(await menu())
    .getAllByRole('button')
    .map((item) => item.textContent);
  expect(items).toEqual(['Pin Thread', 'Rename Thread', 'Move to Topic', 'Settle Thread']);
  await user.click(within(await menu()).getByRole('button', { name: 'Settle Thread' }));
  expect(posts).toEqual([{ action: 'settle', threadId: 'one' }]);
  const note = await screen.findByText(/settled\.$/);
  expect(note.closest('p')?.textContent).toContain('First question settled.');
  expect(within(list()).queryByRole('link', { name: /First question/ })).toBeNull();
  expect(screen.getByRole('heading', { level: 1, name: 'First question' })).toBeTruthy();
  expect(screen.getAllByText('Settled at 15:00').length).toBeGreaterThan(0);
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Thread menu' })),
  );
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(posts.at(-1)).toEqual({ action: 'return', threadId: 'one' });
  const row = await within(list()).findByRole('link', { name: /First question/ });
  expect(row.getAttribute('aria-current')).toBe('page');
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

test('a settled Thread has Return to Threads and no Pin, and says when it settled', async () => {
  const { posts } = serve([...listed, ...settled]);
  const { user } = await openChat({ url: '/chat?thread=three' });
  await screen.findByText('An answer');
  expect(screen.getAllByText('Settled at 07:16').length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: /^(Pin|Unpin)$/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Move to Topic: Fleet' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Thread menu' }));
  expect(
    within(await menu())
      .getAllByRole('button')
      .map((item) => item.textContent),
  ).toEqual(['Rename Thread', 'Move to Topic', 'Return to Threads']);
  await user.click(within(await menu()).getByRole('button', { name: 'Return to Threads' }));
  expect(posts).toEqual([{ action: 'return', threadId: 'three' }]);
  await within(list()).findByRole('link', { name: /Third question/ });
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Thread menu' })),
  );
});

test('a failed settled Thread still reads Settled at in the idle style', async () => {
  serve([...listed, ...settled]);
  await openChat({ url: '/chat?thread=four' });
  const [status] = await screen.findAllByText('Settled at 18:02');
  expect(status?.getAttribute('data-needs')).not.toBe('true');
  expect(screen.queryByText(/Last reply failed/)).toBeNull();
});

test('a draft in a settled Thread says sending returns it', async () => {
  serve([...listed, ...settled]);
  const { user } = await openChat({ url: '/chat?thread=three' });
  await screen.findByText('An answer');
  expect(screen.queryByText('Sending returns this Thread to Threads')).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(false),
  );
  await user.type(screen.getByRole('textbox'), 'Move the scan');
  expect(screen.getByText('Sending returns this Thread to Threads')).toBeTruthy();
});

test('Settle Thread is off with its reason while a Run runs, and posts nothing', async () => {
  const { posts } = serve([{ threadId: 'one', title: 'First question', status: 'thinking' }]);
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  const settle = within(await menu()).getByRole('button', { name: 'Settle Thread' });
  expect(settle.getAttribute('aria-disabled')).toBe('true');
  expect(settle.hasAttribute('disabled')).toBe(false);
  expect(settle.getAttribute('aria-describedby')).toBeTruthy();
  const reason = document.getElementById(settle.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toBe('You can settle it when the reply finishes');
  await user.click(settle);
  expect(posts).toEqual([]);
  expect(screen.getByRole('dialog')).toBeTruthy();
});

test('Rename Thread stays on while a Run runs', async () => {
  serve([{ threadId: 'one', title: 'First question', status: 'thinking' }]);
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  const rename = within(await menu()).getByRole('button', { name: 'Rename Thread' });
  expect(rename.hasAttribute('disabled')).toBe(false);
  expect(rename.getAttribute('aria-disabled')).toBeNull();
});

test('Settle Thread is off with its reason while a Run waits for the owner, and posts nothing', async () => {
  const { posts } = serve([{ threadId: 'one', title: 'First question', status: 'waiting' }]);
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  const settle = within(await menu()).getByRole('button', { name: 'Settle Thread' });
  expect(settle.getAttribute('aria-disabled')).toBe('true');
  const reason = document.getElementById(settle.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toBe('You can settle it when the reply finishes');
  await user.click(settle);
  expect(posts).toEqual([]);
});

test('a refused settle keeps the menu open with the server sentence', async () => {
  const refusal = 'This Thread has a reply in progress. Settle it when the reply finishes.';
  serve(listed, { refuse: refusal });
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  await user.click(within(await menu()).getByRole('button', { name: 'Settle Thread' }));
  expect((await within(await menu()).findByRole('alert')).textContent).toContain(refusal);
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

test('the Settled view groups by when each Thread settled, whatever the filter', async () => {
  serve([...listed, ...settled]);
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'All Threads' }));
  await user.click(await screen.findByRole('button', { name: 'Show Fleet' }));
  await user.click(screen.getByRole('link', { name: /^Settled/ }));
  const view = await screen.findByRole('navigation', { name: 'Settled' });
  expect(
    within(view)
      .getAllByRole('heading')
      .map((h) => h.textContent),
  ).toEqual(['Settled 4', 'Today', 'Yesterday', 'Earlier this week', 'Older']);
  const rows = within(view)
    .getAllByRole('link')
    .map((link) => link.textContent);
  expect(rows).toEqual([
    'Third question07:16Replied',
    'Fourth question18:02Reply failed',
    'Fifth questionThuReplied',
    'Sixth question20 NovReply stopped',
  ]);
  expect(within(view).queryByRole('button', { name: /Send again/ })).toBeNull();
  expect(screen.getByRole('link', { name: 'Threads, 1 need you' })).toBeTruthy();
  await user.click(within(view).getByRole('link', { name: /Third question/ }));
  await screen.findByText('An answer');
  expect(
    within(screen.getByRole('navigation', { name: 'Settled' }))
      .getByRole('link', { name: /Third question/ })
      .getAttribute('aria-current'),
  ).toBe('page');
  await user.click(screen.getByRole('link', { name: 'Threads, 1 need you' }));
  expect(await screen.findByText('Fleet', { selector: 'strong' })).toBeTruthy();
  expect(screen.getByRole('heading', { level: 1, name: 'Third question' })).toBeTruthy();
});

test('the Settled view says so when nothing is settled', async () => {
  serve(listed);
  await openChat({ url: '/chat?settled=true' });
  expect(await screen.findByText('No settled Threads.')).toBeTruthy();
});

test('sending in a settled Thread returns it, and the region shows the list with its row open', async () => {
  const chats: Array<string> = [];
  serve([...listed, ...settled], { onChat: (id) => chats.push(id) });
  const { user } = await openChat({ url: '/chat?thread=three&settled=true' });
  await screen.findByText('An answer');
  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(false),
  );
  await user.type(screen.getByRole('textbox'), 'Move the scan{Enter}');
  const row = await within(await screen.findByRole('navigation', { name: 'Threads' })).findByRole(
    'link',
    { name: /Third question/ },
  );
  expect(chats).toEqual(['three']);
  expect(row.getAttribute('aria-current')).toBe('page');
});

test('the welcome shows only when the Agent has no Threads at all', async () => {
  serve(settled);
  await openChat({ url: '/chat' });
  expect(await screen.findByRole('link', { name: /^Settled/ })).toBeTruthy();
  expect(screen.queryByText('Start your first Thread')).toBeNull();
  expect(screen.queryByText('Your Threads will appear here.')).toBeNull();
});

test('on a phone, Settle Thread returns home with Undo focused', async () => {
  serve(listed);
  const { user, router } = await openChat({ phone: true });
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  await user.click(within(await menu()).getByRole('button', { name: 'Settle Thread' }));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  expect(router.state.location.search).toEqual({});
  await waitFor(() => expect(document.activeElement).toBe(undo));
});

test('on a phone, a settled Thread goes back to the Settled view and keeps the count', async () => {
  serve([...listed, ...settled]);
  const { user } = await openChat({ phone: true, url: '/chat?thread=three' });
  await user.click(await screen.findByRole('button', { name: 'Threads, 1 need you' }));
  expect(await screen.findByRole('navigation', { name: 'Settled' })).toBeTruthy();
});

test('the note goes when another tab returns the Thread and settles it again', async () => {
  serve(listed);
  const { user } = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  await user.click(within(await menu()).getByRole('button', { name: 'Settle Thread' }));
  await screen.findByRole('button', { name: 'Undo' });
  // Another tab returns the Thread and settles it a minute later.
  vi.setSystemTime(new Date(2026, 11, 14, 15, 1));
  for (const action of ['return', 'settle']) {
    await fetch('/api/threads', {
      method: 'POST',
      body: JSON.stringify({ action, threadId: 'one' }),
    });
  }
  window.dispatchEvent(new Event('focus'));
  await screen.findAllByText('Settled at 15:01');
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

test('a settled row shows its last state, not an earlier refused Send again', async () => {
  const sentence = 'The saved provider Gateway is unavailable.';
  serve(listed, { refuseChat: sentence });
  const { user } = await openChat({ url: '/chat?thread=two' });
  await user.click(await screen.findByRole('button', { name: 'Send again in Second question' }));
  await within(list()).findByText(sentence);
  await user.click(screen.getByRole('button', { name: 'Thread menu' }));
  await user.click(within(await menu()).getByRole('button', { name: 'Settle Thread' }));
  await user.click(await screen.findByRole('link', { name: /^Settled/ }));
  await screen.findByRole('heading', { name: 'Today' });
  const row = screen.getByRole('link', { name: /Second question/ });
  expect(row.textContent).toContain('Reply stopped');
  expect(row.textContent).not.toContain(sentence);
});

const undoButtons = () => screen.queryAllByRole('button', { name: 'Undo' });

test('each open client gets Undo for a new automatic settling, and a reload skips it', async () => {
  const { state, posts } = serve(listed);
  const { user, router } = await openChat();
  await screen.findByText('An answer');
  await openChat({ url: '/chat?thread=two' });
  await waitFor(() => expect(screen.getAllByText('An answer')).toHaveLength(2));
  state.set('one', { ...listed[0], settledAt: local(14, 15, 0), autoSettledSequence: 41 });
  window.dispatchEvent(new Event('focus'));
  await waitFor(() => expect(undoButtons()).toHaveLength(2));
  expect(router.state.location.search).toEqual({ thread: 'one' });
  await openChat({ url: '/chat' });
  await waitFor(() => expect(screen.getAllByRole('link', { name: /^Settled/ })).toHaveLength(3));
  expect(undoButtons()).toHaveLength(2);
  await user.click(undoButtons()[0]);
  expect(posts).toEqual([{ action: 'return', threadId: 'one', autoSettledSequence: 41 }]);
  window.dispatchEvent(new Event('focus'));
  await waitFor(() => expect(undoButtons()).toHaveLength(0));
});

test('a focused row that settles itself hands focus to the next row without opening it', async () => {
  const { state } = serve(listed);
  const { router } = await openChat();
  const focused = await screen.findByRole('link', { name: /Second question/ });
  focused.focus();
  state.set('two', {
    ...listed[1],
    status: 'completed',
    settledAt: local(14, 15, 0),
    autoSettledSequence: 42,
  });
  window.dispatchEvent(new Event('focus'));
  await screen.findByRole('button', { name: 'Undo' });
  expect(document.activeElement).toBe(screen.getByRole('link', { name: /First question/ }));
  expect(router.state.location.search).toEqual({ thread: 'one' });
});

test('the newest automatic settling wins a poll, without stealing focus or reviving older notes', async () => {
  const { state } = serve(listed);
  await openChat();
  const menuButton = await screen.findByRole('button', { name: 'Thread menu' });
  menuButton.focus();
  state.set('one', { ...listed[0], settledAt: local(14, 15, 0), autoSettledSequence: 43 });
  state.set('two', {
    ...listed[1],
    status: 'completed',
    settledAt: local(14, 15, 0),
    autoSettledSequence: 42,
  });
  window.dispatchEvent(new Event('focus'));
  const note = await screen.findByText(/settled\.$/);
  expect(note.closest('p')?.textContent).toContain('First question settled.');
  expect(document.activeElement).toBe(menuButton);
  state.set('one', listed[0]);
  window.dispatchEvent(new Event('focus'));
  await screen.findByRole('link', { name: /First question/ });
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

test.each([undefined, 50])(
  'an ignored Undo leaves focus alone on a later return (new sequence %s)',
  async (autoSettledSequence) => {
    const { state } = serve(listed);
    const { user } = await openChat({ url: '/chat?thread=two' });
    await screen.findByText('An answer');
    state.set('one', { ...listed[0], settledAt: local(14, 15, 0), autoSettledSequence: 41 });
    window.dispatchEvent(new Event('focus'));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    // Another client returned and settled the Thread again between polls.
    state.set('one', { ...listed[0], settledAt: local(14, 15, 1), autoSettledSequence });
    await user.click(undo);
    await waitFor(() => expect(document.activeElement?.closest('.topbar')).toBeTruthy());
    expect(state.get('one')?.settledAt).toBe(local(14, 15, 1));
    const composer = screen.getByRole('textbox');
    composer.focus();
    state.set('one', listed[0]);
    window.dispatchEvent(new Event('focus'));
    await screen.findByRole('link', { name: /First question/ });
    expect(document.activeElement).toBe(composer);
  },
);

test('when another client returns the Thread, focus moves from Undo to the returned row', async () => {
  const { state } = serve(listed);
  await openChat();
  await screen.findByText('An answer');
  state.set('one', { ...listed[0], settledAt: local(14, 15, 0), autoSettledSequence: 41 });
  window.dispatchEvent(new Event('focus'));
  (await screen.findByRole('button', { name: 'Undo' })).focus();
  state.set('one', listed[0]);
  window.dispatchEvent(new Event('focus'));
  const row = await screen.findByRole('link', { name: /First question/ });
  expect(document.activeElement).toBe(row);
});

test('Back to Settled forgets focus on Undo before another client returns the Thread', async () => {
  const { state } = serve([...listed, ...settled]);
  const { user, router } = await openChat({ url: '/chat?settled=true' });
  await screen.findByRole('navigation', { name: 'Settled' });
  await user.click(await screen.findByRole('link', { name: /^Threads/ }));
  await screen.findByRole('navigation', { name: 'Threads' });
  state.set('one', { ...listed[0], settledAt: local(14, 15, 0), autoSettledSequence: 41 });
  window.dispatchEvent(new Event('focus'));
  (await screen.findByRole('button', { name: 'Undo' })).focus();
  router.history.back();
  const view = await screen.findByRole('navigation', { name: 'Settled' });
  await within(view).findByRole('link', { name: /First question/ });
  const before = document.activeElement;
  state.set('one', listed[0]);
  window.dispatchEvent(new Event('focus'));
  await waitFor(() =>
    expect(within(view).queryByRole('link', { name: /First question/ })).toBeNull(),
  );
  expect(document.activeElement).toBe(before);
});
