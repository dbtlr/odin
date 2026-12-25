// @vitest-environment jsdom
// The login page's words and states (DESIGN.md, "Login page"), alone and over
// a chat page whose login ended. Where it goes next is in the browser suite.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { LoginPage } from '../src/components/login/login-page.tsx';
import { openChat } from './chat-fixture.tsx';
import { setupPopups } from './popup-fixture.ts';
import { sampleSettings } from './settings-fixture.ts';

beforeAll(setupPopups);
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const field = () => screen.getByLabelText<HTMLInputElement>('Password');
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Log/ });
const note = async () => (await screen.findByRole('alert')).textContent;
const marked = () => field().getAttribute('aria-invalid') === 'true';

function open(answer: () => Response | Promise<Response>) {
  const sent: Array<unknown> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return answer();
  });
  const onLoggedIn = vi.fn();
  render(<LoginPage onLoggedIn={onLoggedIn} />);
  return { sent, onLoggedIn };
}

test('the right password logs in once, and the page stays busy while Odin opens', async () => {
  const { sent, onLoggedIn } = open(() => new Response(null, { status: 204 }));
  const user = userEvent.setup();
  expect(document.activeElement).toBe(field());

  await user.type(field(), 'correct horse{Enter}');

  await waitFor(() => expect(onLoggedIn).toHaveBeenCalledOnce());
  expect(button().textContent).toBe('Logging in…');
  await user.type(field(), '{Enter}');
  expect(sent).toEqual([{ password: 'correct horse' }]);
});

test('a wrong password marks the field, which keeps the text and the focus', async () => {
  open(() => new Response(null, { status: 401 }));
  const user = userEvent.setup();
  await user.type(field(), 'incorrect');
  await user.click(button());

  expect(await note()).toBe('Wrong password. Try again.');
  expect(marked()).toBe(true);
  expect(field().value).toBe('incorrect');
  expect(document.activeElement).toBe(field());
  expect(button().disabled).toBe(false);
});

test('an empty field asks for the password, not the server', async () => {
  const { sent } = open(() => new Response(null, { status: 204 }));
  await userEvent.setup().click(button());

  expect(await note()).toBe('Enter your password.');
  expect(marked()).toBe(true);
  expect(sent).toEqual([]);
});

test('too many tries turn Log in off until the time is up', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  open(() => Response.json({ error: 'Too many tries.', retryAfterSeconds: 70 }, { status: 429 }));
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.type(field(), 'incorrect{Enter}');

  expect(await note()).toBe('Too many tries. Try again in 2 minutes.');
  expect(marked()).toBe(false);
  expect(button().disabled).toBe(true);
  act(() => void vi.advanceTimersByTime(20_000));
  expect(await note()).toBe('Too many tries. Try again in 1 minute.');
  act(() => void vi.advanceTimersByTime(60_000));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button().disabled).toBe(false);
});

test.each([
  [
    'a server that cannot check',
    () => new Response(null, { status: 503 }),
    'Odin can’t log you in now. The server’s log says why.',
  ],
  [
    'a server out of reach',
    () => Promise.reject(new TypeError('fetch failed')),
    'Could not reach the server. Try again.',
  ],
] as const)('%s is not a wrong password', async (_case, answer, words) => {
  open(answer);
  await userEvent.setup().type(field(), 'correct horse{Enter}');

  expect(await note()).toBe(words);
  expect(marked()).toBe(false);
  expect(button().disabled).toBe(false);
});

/** Serves an empty chat page, and refuses it while `ended`, which a login clears unless it `stays`. */
function serve() {
  const server = { ended: false, stays: false, logout: 204, requests: Array<string>() };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    server.requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/login') {
      server.ended = server.stays;
      return new Response(null, { status: 204 });
    }
    if (url === '/api/logout') {
      return new Response(null, { status: server.logout });
    }
    if (server.ended) {
      return Response.json({ error: 'Log in to Odin first.' }, { status: 401 });
    }
    return url === '/api/agent/settings'
      ? Response.json(sampleSettings)
      : url.startsWith('/api/threads')
        ? Response.json({ topics: [], threads: [], transcript: [] })
        : new Response(null, { status: 404 });
  });
  return server;
}

test('a login that ends covers the page, and logging in uncovers it with its draft', async () => {
  const server = serve();
  const { user } = await openChat({ url: '/chat' });
  const draft = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /^Message/ });
  await user.type(draft, 'Half a thought');

  server.ended = true;
  act(() => void window.dispatchEvent(new Event('focus')));
  const cover = await screen.findByRole('dialog', { name: 'Log in to Odin' });
  expect(cover.querySelector('[role="alert"]')).toBeNull();
  expect(screen.queryByText('Log in to Odin first.')).toBeNull();

  await user.type(field(), 'correct horse{Enter}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(draft.isConnected).toBe(true);
  expect(draft.value).toBe('Half a thought');
});

test('a login that ends again at once asks again, with the draft still there', async () => {
  const server = serve();
  const { user } = await openChat({ url: '/chat' });
  const draft = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /^Message/ });
  await user.type(draft, 'Half a thought');
  server.ended = true;
  server.stays = true;
  act(() => void window.dispatchEvent(new Event('focus')));
  await screen.findByRole('dialog');
  const reads = () => server.requests.filter((request) => request.includes('/api/threads')).length;
  const before = reads();

  await user.type(field(), 'correct horse{Enter}');
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  await waitFor(() => expect(button().textContent).toBe('Log in'));
  expect(field().value).toBe('');

  server.stays = false;
  await user.type(field(), 'correct horse{Enter}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(draft.value).toBe('Half a thought');
});

test('Log out is the last row of Settings, and only where there is a login', async () => {
  const server = serve();
  server.logout = 503;
  const { user } = await openChat({ url: '/chat?settings=identity', login: true });
  const settings = await screen.findByRole('navigation', { name: 'Settings' });
  const row = [...settings.querySelectorAll('.thread-row')].at(-1);
  expect(row?.textContent).toBe('Log out');

  await user.click(screen.getByRole('button', { name: 'Log out' }));
  expect(server.requests).toContain('POST /api/logout');
  // Still logged in, and it says so.
  await waitFor(() => expect(row?.textContent).toContain('Could not log out. Try again.'));

  cleanup();
  await openChat({ url: '/chat?settings=identity' });
  await screen.findByRole('navigation', { name: 'Settings' });
  expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
});
