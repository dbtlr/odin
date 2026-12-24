// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { ExchangeApproval } from '@odin/core';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { openChat } from './chat-fixture.tsx';
import { setupPopups } from './popup-fixture.ts';

// A Caller's Request in the list and in its Thread (apps/odin/DESIGN.md,
// "Inputs from a Schedule, a Caller or a Trigger", "Rows" and "Row actions").

beforeAll(setupPopups);
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const caller = 'norn on asgard';
const at = (minute: number) => new Date(2026, 11, 14, 13, minute).toISOString();

const approval: ExchangeApproval = {
  id: 'a1',
  toolCallId: 'call-1',
  toolName: 'mimir_create_task',
  request: 'Let mimir run create_task with title “Fix the export bug”?',
  approve: 'Run it',
  deny: 'Don’t run it',
  why: {
    source: 'policy',
    rule: { source: 'default', row: 'any-other' },
    raisedForUnreadableRule: false,
  },
  requestedAt: at(41),
  afterReplies: 0,
  state: 'waiting',
};

interface Sent {
  readonly status: string;
  readonly caller?: string;
  readonly text?: string;
  readonly askedAt?: string;
  readonly approvals?: ReadonlyArray<ExchangeApproval>;
}

/** Serves one Thread, `one`, whose exchanges are `sent` in order. Posts are kept, and `refuse` answers them. */
function serve(sent: ReadonlyArray<Sent>, { settled = false, refuse = '' } = {}) {
  const posts: Array<{ readonly path: string; readonly body: unknown }> = [];
  const transcript = sent.map(
    ({ text = 'Look at <b>this</b>\nhttps://example.com', ...rest }, n) => ({
      inputId: `i${n}`,
      text,
      attachments: [],
      runId: `r${n}`,
      liveOutput: `r${n}`,
      startedAt: at(40 + n),
      endedAt: at(41 + n),
      reason: rest.status === 'failed' ? 'The model refused.' : undefined,
      replies: [],
      toolCalls: [],
      ...rest,
    }),
  );
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input, 'http://odin');
    if (init?.method === 'POST') {
      posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      return refuse === ''
        ? Response.json({ activeRun: { runId: 'x', run: 'x' } })
        : Response.json({ error: refuse }, { status: 409 });
    }
    return Response.json({
      topics: [],
      threads: [
        {
          threadId: 'one',
          topicId: null,
          pinned: false,
          settledAt: settled ? at(50) : null,
          title: 'Look at this',
          titleFromAttachment: false,
          activityAt: at(41),
          latest: transcript.at(-1),
        },
      ],
      transcript: url.searchParams.get('threadId') === 'one' ? transcript : [],
    });
  });
  return posts;
}

const row = async () => {
  const link = await screen.findByRole('link', { name: /Look at this/ });
  const found = link.closest<HTMLElement>('.thread-row');
  if (found === null) {
    throw new Error('The Thread has no row.');
  }
  return found;
};

test('a Request shows as a fold that names its Caller, with its text as plain text', async () => {
  serve([{ status: 'completed', caller }]);
  await openChat();
  const fold = await screen.findByRole('button', { name: /norn on asgard asked at 13:40/ });
  expect(fold.getAttribute('aria-expanded')).toBe('true');
  const body = fold.closest('.exchange');
  expect(body?.textContent).toContain('Look at <b>this</b>\nhttps://example.com');
  expect(body?.querySelector('a, b')).toBeNull();
  expect(body?.querySelector('.source-line')?.textContent).toBe('norn on asgard, a Caller');
  expect(document.querySelector('.owner')).toBeNull();
});

test('a Request that Odin continued after a restart still says when it was asked', async () => {
  serve([{ status: 'completed', caller, askedAt: at(20) }]);
  await openChat();
  await screen.findByRole('button', { name: /norn on asgard asked at 13:20/ });
});

test('a Request’s fold is closed once something newer follows it', async () => {
  serve([
    { status: 'completed', caller },
    { status: 'completed', text: 'Thanks' },
  ]);
  await openChat();
  const fold = await screen.findByRole('button', { name: /asked at 13:40/ });
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('.owner')?.textContent).toBe('Thanks');
});

test('a row that needs the owner names the Caller, and Run again sends the Request as the Caller', async () => {
  const posts = serve([{ status: 'failed', caller }]);
  const { user } = await openChat({ url: '/chat' });
  const needs = await row();
  expect(needs.querySelector('.row-source')?.textContent).toBe(caller);
  expect(within(needs).getAllByRole('img', { name: 'from a Caller' })).toHaveLength(1);
  within(needs).getByRole('link', { name: /from a Caller.*asgard/ });
  await user.click(
    within(needs).getByRole('button', { name: 'Run again as norn on asgard in Look at this' }),
  );
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({
    path: '/api/requests/again',
    body: { threadId: 'one', inputId: 'i0', runId: expect.any(String) },
  });
});

test('a refused Run again shows the server’s sentence on the row', async () => {
  serve([{ status: 'failed', caller }], { refuse: 'This Request can’t run again.' });
  const { user } = await openChat({ url: '/chat' });
  await user.click(within(await row()).getByRole('button', { name: /^Run again/ }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('This Request can’t run again.');
  expect((await row()).querySelector('.row-source')?.textContent).toBe(caller);
});

test.each([
  ['a row that needs nothing shows the arrow alone', [{ status: 'completed', caller }], true],
  [
    'the owner’s newer message takes the arrow away',
    [{ status: 'completed', caller }, { status: 'completed' }],
    false,
  ],
] as const)('%s', async (_what, sent, arrow) => {
  serve(sent);
  await openChat({ url: '/chat' });
  const found = await row();
  expect(within(found).queryByRole('img', { name: 'from a Caller' }) !== null).toBe(arrow);
  expect(found.querySelector('.row-source')).toBeNull();
});

test('a settled row shows no arrow', async () => {
  serve([{ status: 'completed', caller }], { settled: true });
  await openChat({ url: '/chat?settled=true' });
  expect(within(await row()).queryByRole('img', { name: 'from a Caller' })).toBeNull();
});

test('a long Caller name keeps its last ten characters whole', async () => {
  serve([{ status: 'failed', caller: 'heimdall-observability on asgard-build-runner-02' }]);
  await openChat({ url: '/chat' });
  const cut = (await row()).querySelector('.row-source .middle-cut');
  expect(cut?.lastElementChild?.textContent).toBe('-runner-02');
  expect(cut?.textContent).toBe('heimdall-observability on asgard-build-runner-02');
});

test.each(['failed', 'stopped', 'cut-off'])(
  'under a %s reply, Run again says whom it runs as',
  async (status) => {
    const posts = serve([{ status, caller }]);
    const { user } = await openChat();
    const again = await screen.findByRole('button', { name: 'Run again' });
    expect(document.querySelector('.again-note')?.textContent).toBe(
      'Run again starts it as norn on asgard, not as you.',
    );
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(screen.queryByText(/Run it again to get the reply/) !== null).toBe(status === 'cut-off');
    await user.click(again);
    await waitFor(() => expect(posts[0]?.path).toBe('/api/requests/again'));
  },
);

test('an Approval says which Caller asked, in the Thread and in the row’s popover', async () => {
  serve([{ status: 'waiting', caller, approvals: [approval] }]);
  const { user } = await openChat();
  const said = 'norn on asgard asked for this. Your Policy asks you before this tool runs.';
  const slip = await screen.findByRole('region', { name: /Needs your approval/ });
  expect(slip.querySelector('.slip-detail')?.textContent).toBe(said);
  await user.click(screen.getByRole('button', { name: 'Answer in Look at this' }));
  const popover = await screen.findByRole('dialog');
  expect(popover.querySelector('.slip-detail')?.textContent).toBe(said);
});

test('a rule made from a Request’s Approval is for the Caller', async () => {
  serve([
    {
      status: 'completed',
      caller,
      approvals: [{ ...approval, state: 'approved', answeredAt: at(42) }],
    },
  ]);
  const { user, router } = await openChat();
  await user.click(await screen.findByRole('button', { name: /^You approved/ }));
  await user.click(screen.getByRole('link', { name: /Make a rule for this tool/ }));
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({
      settings: 'policy',
      draftTool: 'mimir_create_task',
      draftCaller: caller,
    }),
  );
});
