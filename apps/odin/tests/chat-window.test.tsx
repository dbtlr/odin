// @vitest-environment jsdom
import { createAgent } from '@ui-sdk/react/agent';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { getRouter } from '../src/router.tsx';
import { Route } from '../src/routes/chat.tsx';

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
  inputId: 'i1',
  startedAt: stamp,
  endedAt: stamp,
};
function snapshot(status: string = 'stopped') {
  const threads = [
    { threadId: 'one', title: 'First question', activityAt: stamp, latest },
    {
      threadId: 'two',
      title: 'Second question',
      activityAt: stamp,
      latest: { ...latest, status, runId: 'r2', inputId: 'i2', text: 'Follow-up' },
    },
  ];
  return Response.json({ threads, transcript: [{ ...latest, replies: ['First answer'] }] });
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
