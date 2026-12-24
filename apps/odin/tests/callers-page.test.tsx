// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { servableTools } from '@odin/core';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import type { CallerView, CallersView, PairingRequest } from '../src/callers-api.ts';
import { clock } from '../src/components/chat/status.tsx';
import { momentWords, toolGroups } from '../src/components/settings/callers/words.ts';
import { openChat } from './chat-fixture.tsx';
import { setupPopups } from './popup-fixture.ts';
import { sampleSettings } from './settings-fixture.ts';

// The Callers section in Settings and a request's row on home
// (apps/odin/DESIGN.md, "Callers"), against a stand-in server.

beforeAll(() => {
  setupPopups();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const name = 'mimir on asgard';
const now = new Date();
now.setHours(16, 10, 0, 0);
const requestedAt = now.toISOString();
const expiresAt = new Date(now.getTime() + 600_000).toISOString();

const request = (over: Partial<PairingRequest> = {}): PairingRequest => ({
  id: 'r1',
  name,
  code: 'K7QM-4XTD',
  requestedAt,
  expiresAt,
  ...over,
});
const caller = (over: Partial<CallerView> = {}): CallerView => ({
  name,
  status: 'paired',
  tools: ['search_history', 'read_thread'],
  revision: 1,
  pairedAt: '2026-12-12T09:40:00',
  revokedAt: null,
  lastCalledAt: requestedAt,
  ...over,
});
const view = (over: Partial<CallersView> = {}): CallersView => ({
  callers: [],
  waiting: [],
  tools: ['search_history', 'read_thread', 'read_brief', 'schedule_history'],
  ...over,
});

interface Server {
  view: CallersView;
  change?: (body: unknown) => Response | Promise<Response>;
}

/** A server that accepts every change, after which it answers `after`. */
function accepting(before: CallersView, after: CallersView): Server {
  const server: Server = {
    view: before,
    change: () => {
      server.view = after;
      return Response.json(after);
    },
  };
  return server;
}

/** Serves `server.view`, which a test or `change` may replace as it goes. */
function serve(server: Server) {
  const posted: Array<unknown> = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://odin.test');
    if (url.pathname === '/api/callers' && init?.method === 'POST') {
      const body: unknown = JSON.parse(String(init.body));
      posted.push(body);
      return server.change?.(body) ?? Response.json(server.view);
    }
    if (url.pathname === '/api/callers') {
      return Response.json(server.view);
    }
    if (url.pathname === '/api/agent/settings') {
      return Response.json(sampleSettings);
    }
    if (url.pathname === '/api/threads') {
      const pairing = server.view.waiting.map((waiting) => ({
        id: waiting.id,
        name: waiting.name,
        requestedAt: waiting.requestedAt,
      }));
      return Response.json({ topics: [], threads: [], transcript: [], pairing });
    }
    return Response.json({ error: 'Not part of this test.' }, { status: 404 });
  });
  return posted;
}

const list = '/chat?settings=callers';
const approval = '/chat?settings=callers&pairing=r1';
const callerPage = `/chat?settings=callers&caller=${encodeURIComponent(name)}`;
const heading = (title: string) => screen.findByRole('heading', { level: 1, name: title });
const box = (label: RegExp) => screen.findByRole('checkbox', { name: label });
const button = (label: string) => screen.findByRole<HTMLButtonElement>('button', { name: label });
const ticked = () =>
  screen
    .getAllByRole('checkbox')
    .filter((each) => each.getAttribute('aria-checked') === 'true')
    .map((each) => each.closest('.check-row')?.querySelector('code')?.textContent);

test('every tool Odin can serve has a label in one group', () => {
  const listed = toolGroups([...servableTools]).flatMap(({ tools }) => tools);
  expect(listed.map((tool) => tool.name).toSorted()).toEqual([...servableTools].toSorted());
  expect(listed.filter((tool) => tool.label === undefined)).toEqual([]);
});

test('the list shows the waiting request, then the paired and the revoked Callers', async () => {
  serve({
    view: view({
      waiting: [request()],
      callers: [
        caller({ name: 'loom on asgard' }),
        caller({
          name: 'old laptop',
          status: 'revoked',
          revokedAt: requestedAt,
          tools: ['read_brief'],
        }),
      ],
    }),
  });
  const { user } = await openChat({ url: list });
  expect(await heading('Callers')).toBeTruthy();
  const waiting = await screen.findByRole('region', { name: 'Wants to pair' });
  expect(waiting.textContent).toContain(`Code K7QM-4XTD, expires at ${clock(expiresAt)}`);
  expect(within(waiting).getByText(name)).toBeTruthy();
  const paired = screen.getByRole('region', { name: 'Paired' });
  expect(within(paired).getByRole('link').textContent).toContain('2 tools, paired 12 Dec');
  const revoked = screen.getByRole('region', { name: 'Revoked' });
  expect(within(revoked).getByRole('link').textContent).toContain('Revoked today');
  // The Settings index names the request, which outranks the count of Callers.
  expect(screen.getByRole('link', { name: /^Callers/ }).textContent).toContain(
    '1 project wants to pair',
  );
  await user.click(within(waiting).getByRole('button', { name: `Review ${name}` }));
  expect(await heading('Pair a Caller')).toBeTruthy();
});

test('with nothing paired the list says how to start, or that Odin serves no tools', async () => {
  const server: Server = { view: view() };
  serve(server);
  await openChat({ url: list });
  expect(await screen.findByText(/^To pair a project, start from a session in it\./)).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Paired' })).toBeNull();
  cleanup();
  server.view = view({ tools: [] });
  await openChat({ url: list });
  expect(await screen.findByText(/^Odin serves no tools to Callers\./)).toBeTruthy();
});

test('a new Caller starts with nothing ticked, and is approved with the tools the owner ticks', async () => {
  const posted = serve(
    accepting(
      view({ waiting: [request()] }),
      view({ callers: [caller({ tools: ['read_brief'], lastCalledAt: null })] }),
    ),
  );
  const { user } = await openChat({ url: approval });
  expect(await screen.findByText('K7QM-4XTD')).toBeTruthy();
  expect(ticked()).toEqual([]);
  expect((await button('Approve')).disabled).toBe(true);
  expect(screen.getByText('Choose at least one tool to approve.')).toBeTruthy();
  await user.click(await box(/^Read the briefs/));
  await user.click(await button('Approve'));
  expect(posted).toEqual([
    { action: 'approve', id: 'r1', name, tools: ['read_brief'], replaces: null },
  ]);
  // The owner lands on the Caller, told what its session does next.
  expect(await heading(name)).toBeTruthy();
  expect(
    screen.getByText(/^Paired at .* Its session has 10 minutes to collect the key\.$/),
  ).toBeTruthy();
  expect(screen.getByText(/Not called yet\.$/)).toBeTruthy();
});

test('pairing again says so, starts from the Caller’s tools, and names the replacement', async () => {
  const posted = serve({ view: view({ waiting: [request()], callers: [caller()] }) });
  const { user } = await openChat({ url: approval });
  const note = await screen.findByText(/^is already paired\.$/);
  expect(note.textContent).toBe(`${name} is already paired.`);
  expect(ticked()).toEqual(['search_history', 'read_thread']);
  await user.click(await button('Approve and replace key'));
  expect(posted).toMatchObject([{ replaces: 1, tools: ['search_history', 'read_thread'] }]);
});

test('pairing a revoked Caller again gives it a key, and replaces none', async () => {
  const revoked = caller({ status: 'revoked', revokedAt: requestedAt });
  const posted = serve({ view: view({ waiting: [request()], callers: [revoked] }) });
  const { user } = await openChat({ url: approval });
  expect(await screen.findByText(/Approving gives it a new key\./)).toBeTruthy();
  await user.click(await button('Approve'));
  expect(posted).toMatchObject([{ action: 'approve', replaces: 1 }]);
});

test('the note, the button and the starting ticks follow the name, but never the owner’s ticks', async () => {
  serve({ view: view({ waiting: [request({ name: 'mimir' })], callers: [caller()] }) });
  const { user } = await openChat({ url: approval });
  const field = await screen.findByRole('textbox', { name: 'Name' });
  expect(await button('Approve')).toBeTruthy();
  await user.type(field, ' on asgard');
  expect(await button('Approve and replace key')).toBeTruthy();
  expect(ticked()).toEqual(['search_history', 'read_thread']);
  await user.type(field, '!');
  expect(ticked()).toEqual([]);
  await user.click(await box(/^Read the briefs/));
  await user.type(field, '{Backspace}');
  expect(await button('Approve and replace key')).toBeTruthy();
  expect(ticked()).toEqual(['read_brief']);
});

test('a name Odin cannot take keeps Approve off and says why', async () => {
  serve({ view: view({ waiting: [request()] }) });
  const { user } = await openChat({ url: approval });
  await user.click(await box(/^Read the briefs/));
  await user.type(await screen.findByRole('textbox', { name: 'Name' }), ' ');
  expect((await screen.findByRole('alert')).textContent).toContain('no space at either end');
  expect((await button('Approve')).disabled).toBe(true);
});

test('Select all ticks every tool, and becomes Clear all', async () => {
  serve({ view: view({ waiting: [request()] }) });
  const { user } = await openChat({ url: approval });
  await user.click(await button('Select all'));
  expect(ticked()).toHaveLength(4);
  await user.click(await button('Clear all'));
  expect(ticked()).toEqual([]);
});

const serving = ['send_request', 'search_history', 'read_thread'];
const requestsBox = () => box(/^Let it send Requests/);

test('Requests alone pair a Caller, and Select all and Clear all leave them alone', async () => {
  const posted = serve(
    accepting(
      view({ waiting: [request()], tools: serving }),
      view({ callers: [caller({ tools: ['send_request'] })], tools: serving }),
    ),
  );
  const { user } = await openChat({ url: approval });
  const requests = await requestsBox();
  expect(requests.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText('To approve, let it send Requests or choose a tool.')).toBeTruthy();
  expect(requests.closest('.check-row')?.textContent).toContain(
    'odin answers with everything it can read',
  );
  await user.click(await button('Select all'));
  expect(requests.getAttribute('aria-checked')).toBe('false');
  await user.click(requests);
  await user.click(await button('Clear all'));
  expect((await requestsBox()).getAttribute('aria-checked')).toBe('true');
  await user.click(await button('Approve'));
  expect(posted).toMatchObject([{ action: 'approve', tools: ['send_request'] }]);
});

test.each([
  [['send_request'], 'Requests, paired 12 Dec'],
  [['send_request', 'read_brief'], 'Requests and 1 tool, paired 12 Dec'],
  [['search_history', 'read_brief'], '2 tools, paired 12 Dec'],
])('a Caller granted %j is listed as “%s”', async (tools, said) => {
  serve({ view: view({ callers: [caller({ tools })], tools: serving }) });
  await openChat({ url: list });
  const paired = await screen.findByRole('region', { name: 'Paired' });
  expect(within(paired).getByRole('link').textContent).toContain(name + said);
});

test('a Caller’s page saves a change of Requests, and says what to tick when nothing is', async () => {
  const posted = serve({
    view: view({ callers: [caller({ tools: ['send_request'] })], tools: serving }),
  });
  const { user } = await openChat({ url: callerPage });
  await user.click(await requestsBox());
  expect((await button('Save')).disabled).toBe(true);
  expect(screen.getByText('To save, let it send Requests or choose a tool.')).toBeTruthy();
  await user.click(await box(/^Read a Thread/));
  await user.click(await button('Save'));
  expect(posted).toEqual([{ action: 'tools', name, revision: 1, tools: ['read_thread'] }]);
});

test.each([
  ['not granted, the section is absent', ['read_thread'], false],
  ['granted, the section stays and says so', ['send_request'], true],
])('when Odin does not serve Requests and they are %s', async (_what, tools, shown) => {
  serve({ view: view({ callers: [caller({ tools })], tools: ['read_thread'] }) });
  await openChat({ url: callerPage });
  await box(/^Read a Thread/);
  const section = screen.queryByRole('region', { name: 'Requests' });
  expect(section !== null).toBe(shown);
  if (section !== null) {
    expect(section.textContent).toContain('Odin doesn’t serve this now.');
  }
});

test('a revoked Caller’s Requests stay, disabled, and no tools section shows when none is served', async () => {
  const revoked = caller({ status: 'revoked', revokedAt: requestedAt, tools: ['send_request'] });
  serve({ view: view({ callers: [revoked], tools: ['send_request'] }) });
  await openChat({ url: callerPage });
  const requests = await requestsBox();
  expect(requests.getAttribute('aria-checked')).toBe('true');
  expect(
    requests.getAttribute('aria-disabled') ?? requests.getAttribute('disabled'),
  ).not.toBeNull();
  expect(screen.queryByText('Tools it may use')).toBeNull();
});

test('a refused approval keeps the page and its ticks, with the server’s sentence', async () => {
  serve({
    view: view({ waiting: [request()] }),
    change: () => Response.json({ error: `${name} is already a Caller.` }, { status: 409 }),
  });
  const { user } = await openChat({ url: approval });
  await user.click(await box(/^Read the briefs/));
  await user.click(await button('Approve'));
  expect((await screen.findByRole('alert')).textContent).toContain('is already a Caller');
  expect(ticked()).toEqual(['read_brief']);
});

test('Decline answers the request and returns to the list', async () => {
  const posted = serve(accepting(view({ waiting: [request()] }), view()));
  const { user } = await openChat({ url: approval });
  await user.click(await button('Decline'));
  expect(posted).toEqual([{ action: 'decline', id: 'r1' }]);
  const title = await heading('Callers');
  await waitFor(() => expect(document.activeElement).toBe(title));
});

test('a request that no longer waits says to start again', async () => {
  serve({ view: view() });
  await openChat({ url: approval });
  expect((await screen.findByRole('alert')).textContent).toContain('no longer waits');
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
});

test('a change of tools is a draft until saved, and the index says so', async () => {
  const posted = serve(
    accepting(
      view({ callers: [caller()] }),
      view({ callers: [caller({ tools: ['search_history'], revision: 2 })] }),
    ),
  );
  const { user } = await openChat({ url: callerPage });
  expect(await heading(name)).toBeTruthy();
  expect(
    screen.getByText(
      `Paired ${momentWords(caller().pairedAt)}. Last called today at ${clock(requestedAt)}.`,
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  await user.click(await box(/^Read a Thread/));
  expect(screen.getByRole('link', { name: /^Callers.*Edited, not saved/ })).toBeTruthy();
  await user.click(await box(/^Search Threads/));
  expect((await button('Save')).disabled).toBe(true);
  expect(screen.getByText('Choose at least one tool to save.')).toBeTruthy();
  await user.click(await box(/^Search Threads/));
  await user.click(await button('Save'));
  expect(posted).toEqual([{ action: 'tools', name, revision: 1, tools: ['search_history'] }]);
  expect(await screen.findByText(/^Saved at .* Its next call follows these tools\.$/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('a Caller changed elsewhere keeps the draft and turns Save off until Discard', async () => {
  const server: Server = { view: view({ callers: [caller()] }) };
  serve(server);
  const { user } = await openChat({ url: callerPage });
  await user.click(await box(/^Read a Thread/));
  server.view = view({ callers: [caller({ revision: 2, tools: ['read_brief'] })] });
  window.dispatchEvent(new Event('focus'));
  expect((await screen.findByRole('alert')).textContent).toContain('This Caller changed');
  expect((await button('Save')).disabled).toBe(true);
  expect(ticked()).toEqual(['search_history']);
  await user.click(await button('Discard'));
  expect(ticked()).toEqual(['read_brief']);
});

test('a granted tool that Odin no longer serves stays listed, and says so', async () => {
  serve({ view: view({ callers: [caller({ tools: ['read_brief'] })], tools: ['read_thread'] }) });
  await openChat({ url: callerPage });
  const brief = await box(/^Read the briefs/);
  expect(brief.closest('.check-row')?.textContent).toContain('Odin doesn’t serve this now.');
  expect(ticked()).toEqual(['read_brief']);
});

test.each([false, true])('revoking a key is confirmed first, on a phone: %s', async (phone) => {
  const posted = serve(
    accepting(
      view({ callers: [caller()] }),
      view({ callers: [caller({ status: 'revoked', revokedAt: requestedAt })] }),
    ),
  );
  const { user } = await openChat({ url: callerPage, phone });
  await user.click(await button('Revoke key'));
  const dialog = await screen.findByRole('dialog');
  expect(posted).toEqual([]);
  await user.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
  expect(posted).toEqual([{ action: 'revoke', name }]);
  // The page is read only now: its tools show, and nothing can change them.
  expect(await screen.findByText(/^Revoked today at/)).toBeTruthy();
  expect(ticked()).toEqual(['search_history', 'read_thread']);
  expect((await box(/^Search Threads/)).hasAttribute('data-disabled')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Select all' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Revoke key' })).toBeNull();
});

test('home shows a waiting request in Needs you, and Review opens its approval', async () => {
  serve({ view: view({ waiting: [request()] }) });
  const { user } = await openChat({ url: '/chat', phone: true });
  const needs = (await screen.findByRole('heading', { name: 'Needs you' })).closest('section')!;
  expect(needs.textContent).toContain('Wants to pair');
  expect(needs.textContent).not.toContain('K7QM');
  await user.click(within(needs).getByRole('button', { name: `Review ${name}` }));
  expect(await heading('Pair a Caller')).toBeTruthy();
  expect(await screen.findByText('K7QM-4XTD')).toBeTruthy();
});

test('the count beside Threads in Settings includes a waiting request', async () => {
  serve({ view: view({ waiting: [request()] }) });
  await openChat({ url: list });
  expect(await screen.findByRole('link', { name: 'Threads, 1 need you' })).toBeTruthy();
});

test('approving a pairing keeps an unsaved edit of that Caller, to discard by choice', async () => {
  serve(
    accepting(
      view({ waiting: [request()], callers: [caller()] }),
      view({ callers: [caller({ revision: 2 })] }),
    ),
  );
  const { user } = await openChat({ url: callerPage });
  await user.click(await box(/^Read the briefs/));
  await user.click(screen.getByRole('link', { name: 'Callers' }));
  await user.click(await button(`Review ${name}`));
  await user.click(await button('Approve and replace key'));
  expect(await heading(name)).toBeTruthy();
  expect(ticked()).toEqual(['search_history', 'read_thread', 'read_brief']);
  expect((await screen.findByRole('alert')).textContent).toContain('This Caller changed');
  await user.click(await button('Discard'));
  expect(ticked()).toEqual(['search_history', 'read_thread']);
});

const index = () =>
  within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', {
    name: /^Callers/,
  }).textContent;

test('a refused approval leaves the index once its request no longer waits', async () => {
  const server: Server = {
    view: view({ waiting: [request()] }),
    change: () => {
      server.view = view({ waiting: [request({ id: 'r2', name: 'loom' })] });
      return Response.json({ error: 'This request no longer waits.' }, { status: 409 });
    },
  };
  serve(server);
  const { user } = await openChat({ url: approval });
  await user.click(await box(/^Read the briefs/));
  await user.click(await button('Approve'));
  await waitFor(() => expect(index()).toContain('1 project wants to pair'));
});

test('an edit of a Caller revoked elsewhere leaves the index with its page read only', async () => {
  const server: Server = { view: view({ callers: [caller()] }) };
  serve(server);
  const { user } = await openChat({ url: callerPage });
  await user.click(await box(/^Read a Thread/));
  expect(index()).toContain('Edited, not saved');
  server.view = view({
    callers: [caller({ status: 'revoked', revokedAt: requestedAt, revision: 2 })],
  });
  window.dispatchEvent(new Event('focus'));
  await waitFor(() => expect(index()).toContain('None paired'));
});

test('Review on home never calls a new request expired while the Callers load', async () => {
  const server: Server = { view: view() };
  serve(server);
  const { user, router } = await openChat({ url: list });
  expect(await screen.findByText(/^To pair a project/)).toBeTruthy();
  await router.navigate({ to: '/chat', search: {} });
  server.view = view({ waiting: [request()] });
  const review = await screen.findByRole('button', { name: `Review ${name}` }, { timeout: 4000 });
  let loading = true;
  const answer = globalThis.fetch;
  vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
    if (String(call[0]).startsWith('/api/callers')) {
      await waitFor(() => expect(loading).toBe(false), { timeout: 4000 });
    }
    return answer(...call);
  });
  await user.click(review);
  expect(await screen.findByRole('link', { name: 'Callers' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  loading = false;
  expect(await screen.findByText('K7QM-4XTD')).toBeTruthy();
});

test.each([
  ['another tick', (user: UserEvent) => box(/^Search Threads/).then((each) => user.click(each))],
  [
    'a rename and back',
    async (user: UserEvent) =>
      user.type(await screen.findByRole('textbox', { name: 'Name' }), '!{Backspace}'),
  ],
])(
  'a Caller that changed since the owner ticked its tools needs a second Approve, even after %s',
  async (_what, edit) => {
    const server: Server = { view: view({ waiting: [request()], callers: [caller()] }) };
    const posted = serve(server);
    const { user } = await openChat({ url: approval });
    await user.click(await box(/^Read the briefs/));
    // Another browser revokes the Caller, which the page shows on its next poll.
    server.view = view({
      waiting: [request()],
      callers: [caller({ status: 'revoked', revokedAt: requestedAt, revision: 2 })],
    });
    window.dispatchEvent(new Event('focus'));
    expect(await button('Approve')).toBeTruthy();
    await edit(user);
    const chosen = ticked();
    await user.click(await button('Approve'));
    expect((await screen.findByRole('alert')).textContent).toContain('changed after you chose');
    expect(posted).toEqual([]);
    await user.click(await button('Approve'));
    expect(posted).toMatchObject([{ replaces: 2, tools: chosen }]);
  },
);
