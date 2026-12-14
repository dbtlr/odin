// @vitest-environment jsdom
import { createAgent } from '@ui-sdk/react/agent';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { within, render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupPopups } from './popup-fixture.ts';
import { beforeAll, afterEach, expect, test, vi } from 'vite-plus/test';
import { getRouter } from '../src/router.tsx';
import { Route } from '../src/routes/chat.tsx';

beforeAll(setupPopups);
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const stamp = '2026-12-12T10:30:00Z';
const latest = {
  status: 'completed',
  runId: 'r1',
  text: 'First question',
  attachments: [],
  inputId: 'i1',
  startedAt: stamp,
  endedAt: stamp,
};
function snapshot(status: string = 'stopped') {
  const threads = [
    {
      threadId: 'one',
      pinned: true,
      settledAt: null,
      topicId: 'fleet',
      title: 'First question',
      titleFromAttachment: false,
      activityAt: stamp,
      latest,
    },
    {
      threadId: 'two',
      pinned: true,
      settledAt: null,
      topicId: null,
      title: 'Second question',
      titleFromAttachment: false,
      activityAt: stamp,
      latest: { ...latest, status, runId: 'r2', inputId: 'i2', text: 'Follow-up' },
    },
  ];
  return Response.json({
    topics: [{ id: 'fleet', name: 'Fleet', revision: 'r' }],
    threads,
    transcript: [{ ...latest, replies: ['First answer'] }],
  });
}
async function openChat(firstUse = false) {
  if (!firstUse) {
    localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Fjord' }));
  }
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('scrollTo', vi.fn());
  const router = getRouter();
  router.update({ history: createMemoryHistory({ initialEntries: ['/chat?thread=one'] }) });
  // The memory router mounts in a div and has no server function transport.
  Route.options.loader = async () => ({
    name: 'Mira',
    initial: 'M',
    avatarUrl: undefined,
  });
  Object.assign(router.routeTree.options, { shellComponent: undefined });
  // Load the lazy route first, so a cold start doesn't spend findByRole's timeout.
  await router.load();
  render(<RouterProvider router={router} />);
  return userEvent.setup();
}
test('switching keeps navigation and a locked composer while the new transcript loads', async () => {
  const pending = new Promise<Response>(() => {});
  vi.stubGlobal('fetch', async (url: string) =>
    url.includes('threadId=two') ? pending : snapshot(),
  );
  const user = await openChat();
  await user.click(await screen.findByRole('link', { name: /Second question/ }));
  await waitFor(() => expect(screen.queryByText('First answer')).toBeNull());
  expect(screen.getByRole('heading', { name: 'Second question' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Threads' })).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(true);
});

test('a retry refusal stays visible after another tab moves its row to Working', async () => {
  let raced = false;
  const refusal = 'Another tab is already working on this Thread.';
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/chat') {
      raced = true;
      return Response.json({ error: refusal }, { status: 409 });
    }
    return snapshot(raced ? 'thinking' : 'stopped');
  });
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Send again in Second question' }));
  await screen.findByRole('heading', { name: 'Working' });
  expect(screen.getByRole('alert').textContent).toContain(refusal);
  expect(screen.getByText('First answer')).toBeTruthy();
});

test('a browser without randomUUID submits the first message with client ids', async () => {
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const post = vi.fn();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/chat') {
      post(JSON.parse(String(init.body)));
      return Response.json({ error: 'Test refusal' }, { status: 409 });
    }
    return snapshot();
  });
  const user = await openChat();
  await screen.findByText('First answer');
  await user.click(screen.getByRole('button', { name: 'New Thread' }));
  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(false),
  );
  await user.type(screen.getByRole('textbox'), 'New message{Enter}');
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({
      threadId: expect.any(String),
      runId: expect.any(String),
      messages: [expect.objectContaining({ content: 'New message', id: expect.any(String) })],
    }),
  );
});

test('the first theme choice opens the requested Thread and survives a reload without following the device', async () => {
  const agent = createAgent();
  vi.stubGlobal('fetch', async () => snapshot());
  const user = await openChat(true);
  const iris = await screen.findByRole('button', { name: 'Iris Dark' });
  iris.focus();
  await user.keyboard('{Enter}');
  expect(iris.getAttribute('aria-pressed')).toBe('true');
  expect(agent.snapshot().map((item) => item.label)).toContain('Use Iris');
  screen.getByRole('button', { name: 'Use Iris' }).focus();
  await user.keyboard('{Enter}');
  await screen.findByText('First answer');
  expect(screen.getByRole('main').contains(document.activeElement)).toBe(true);
  cleanup();
  await openChat(true);
  await screen.findByText('First answer');
  expect(document.documentElement.dataset.theme).toBe('Iris');
});

test('if preferences cannot be saved, chat still opens in the chosen theme with a warning', async () => {
  vi.stubGlobal('fetch', async () => snapshot());
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage blocked');
  });
  try {
    const user = await openChat(true);
    await user.click(await screen.findByRole('button', { name: 'Ember Dark' }));
    await user.click(screen.getByRole('button', { name: 'Use Ember' }));
    await screen.findByText('First answer');
    expect(document.documentElement.dataset.theme).toBe('Ember');
    expect(screen.getByRole('alert').textContent).toContain('until you reload');
  } finally {
    write.mockRestore();
  }
});

test('the inbox gives attention priority over pins and exposes the pinned Thread actions', async () => {
  const edits: Array<unknown> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init?.method === 'POST') {
      edits.push(JSON.parse(String(init.body)));
      return Response.json({});
    }
    return snapshot();
  });
  const user = await openChat();
  await screen.findByRole('heading', { name: 'Pinned' });
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
    'Needs you',
    'Pinned',
  ]);
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.getByRole('link', { name: /First question/ }).textContent).toContain('Fleet');
  await user.click(screen.getByRole('button', { name: 'Unpin' }));
  expect(edits).toEqual([{ action: 'pin', threadId: 'one', pinned: false }]);
});

test('filtering counts only hidden attention and cancelling removal sends nothing', async () => {
  const calls: Array<unknown> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init?.method === 'POST') {
      calls.push(init.body);
    }
    return snapshot();
  });
  const agent = createAgent();
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'All Threads' }));
  expect(agent.snapshot().map((item) => item.label)).toContain('New Thread in Fleet');
  await user.click(await screen.findByRole('button', { name: 'Show Fleet' }));
  expect(screen.queryByRole('link', { name: /Second question/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'All Threads, 1 need you' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Manage Fleet' }));
  await user.click(await screen.findByRole('button', { name: 'Remove Topic' }));
  expect(screen.getByText(/1 Thread will move to Unfiled/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Keep Fleet' }));
  expect(calls).toEqual([]);
});

test('starting from a Topic preselects it and a refusal keeps the draft and destination', async () => {
  const post = vi.fn();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/chat') {
      post(JSON.parse(String(init.body)));
      return Response.json({ error: 'Test refusal' }, { status: 409 });
    }
    return snapshot();
  });
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'All Threads' }));
  await user.click(await screen.findByRole('button', { name: 'New Thread in Fleet' }));
  await screen.findByRole('button', { name: 'Topic for new Thread: Fleet' });
  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(false),
  );
  await user.type(screen.getByRole('textbox'), 'New message{Enter}');
  await screen.findByText('Test refusal');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('New message');
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ forwardedProps: { topicId: 'fleet' } }),
  );
});

test('creating from Move files this Thread and renaming uses the displayed revision', async () => {
  const changes: Array<unknown> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init?.method === 'POST') {
      changes.push(JSON.parse(String(init.body)));
      return Response.json({ topicId: 'ops' });
    }
    return snapshot();
  });
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Move to Topic: Fleet' }));
  await user.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'New Topic' }),
  );
  await user.type(await screen.findByRole('textbox', { name: 'Topic name' }), 'Ops');
  await user.click(screen.getByRole('button', { name: 'Create Topic' }));
  await waitFor(() =>
    expect(changes).toEqual([
      { action: 'create', name: 'Ops' },
      { action: 'move', threadId: 'one', from: 'fleet', topicId: 'ops' },
    ]),
  );
  await user.click(screen.getByRole('button', { name: 'All Threads' }));
  await user.click(await screen.findByRole('button', { name: 'Manage Fleet' }));
  await user.click(await screen.findByRole('button', { name: 'Rename Topic' }));
  const field = await screen.findByRole('textbox', { name: 'Topic name' });
  await user.clear(field);
  await user.type(field, 'Machines');
  await user.click(screen.getByRole('button', { name: 'Save name' }));
  expect(changes.at(-1)).toEqual({
    action: 'rename',
    topicId: 'fleet',
    revision: 'r',
    name: 'Machines',
  });
});

test('a refused pin is only reported on the Thread it names', async () => {
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) =>
    init?.method === 'POST'
      ? Response.json({ error: 'Pin unavailable.' }, { status: 409 })
      : snapshot(),
  );
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Unpin' }));
  await screen.findByText('Pin unavailable.');
  await user.click(screen.getByRole('link', { name: /Second question/ }));
  await screen.findByRole('heading', { name: 'Second question' });
  expect(screen.queryByText('Pin unavailable.')).toBeNull();
});

test('a removed draft destination needs an explicit replacement and keeps unsent text', async () => {
  let removed = false;
  vi.stubGlobal('fetch', async () =>
    removed ? Response.json({ threads: [], topics: [], transcript: [] }) : snapshot(),
  );
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'All Threads' }));
  await user.click(await screen.findByRole('button', { name: 'New Thread in Fleet' }));
  await screen.findByRole('button', { name: 'Topic for new Thread: Fleet' });
  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(false),
  );
  await user.type(screen.getByRole('textbox'), 'Keep this');
  removed = true;
  window.dispatchEvent(new Event('focus'));
  await screen.findByText(/Choose a destination before sending/);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Topic for new Thread: Choose Topic' }));
  await user.click(await screen.findByRole('button', { name: 'Unfiled' }));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Keep this');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(false);
});

test('leaving an empty Topic draft restores Unfiled but switching with text keeps the destination', async () => {
  vi.stubGlobal('fetch', async () => snapshot());
  const user = await openChat();
  async function startInFleet() {
    await user.click(await screen.findByRole('button', { name: 'All Threads' }));
    await user.click(await screen.findByRole('button', { name: 'New Thread in Fleet' }));
    await screen.findByRole('button', { name: 'Topic for new Thread: Fleet' });
    await waitFor(() =>
      expect(screen.getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(false),
    );
  }
  await startInFleet();
  await user.click(screen.getByRole('button', { name: 'All Threads, 1 need you' }));
  expect(screen.getByRole('button', { name: 'Topic for new Thread: Unfiled' })).toBeTruthy();
  await startInFleet();
  await user.type(screen.getByRole('textbox'), 'Backups');
  await user.click(screen.getByRole('button', { name: 'All Threads, 1 need you' }));
  expect(screen.getByRole('button', { name: 'Topic for new Thread: Fleet' })).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Backups');
});
