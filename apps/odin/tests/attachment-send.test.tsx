// @vitest-environment jsdom
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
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
const shotId = 'a'.repeat(64);
const logId = 'b'.repeat(64);
const stored = [
  {
    id: shotId,
    name: 'Screenshot 2026-12-13 at 09.41.png',
    contentType: 'image/png',
    size: 120_000,
    url: `/api/attachments/${shotId}`,
  },
  {
    id: logId,
    name: 'cliproxy.log',
    contentType: 'text/plain; charset=utf-8',
    size: 38_912,
    url: `/api/attachments/${logId}`,
  },
];
const latest = {
  status: 'failed',
  reason: 'The model was unavailable.',
  runId: 'r1',
  liveOutput: 'r1',
  text: '',
  attachments: stored,
  inputId: 'i1',
  startedAt: stamp,
  endedAt: stamp,
};
function snapshot() {
  return Response.json({
    topics: [],
    threads: [
      {
        threadId: 'one',
        pinned: false,
        settledAt: null,
        topicId: null,
        title: stored[0].name,
        titleFromAttachment: true,
        activityAt: stamp,
        latest,
      },
    ],
    transcript: [{ ...latest, replies: [] }],
  });
}
async function openChat(posts: Array<{ messages: Array<{ content: unknown }> }>) {
  localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Fjord' }));
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/chat') {
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ error: 'Another device started a Run.' }, { status: 409 });
    }
    return snapshot();
  });
  URL.createObjectURL = () => 'blob:tile';
  URL.revokeObjectURL = () => {};
  const router = getRouter();
  router.update({ history: createMemoryHistory({ initialEntries: ['/chat?thread=one'] }) });
  Route.options.loader = async () => ({
    identity: { name: 'Mira', initial: 'M', avatarUrl: undefined },
    login: false,
  });
  Object.assign(router.routeTree.options, { shellComponent: undefined });
  await router.load();
  render(<RouterProvider router={router} />);
  return userEvent.setup({ applyAccept: false });
}
function newestContent(posts: Array<{ messages: Array<{ content: unknown }> }>) {
  return posts.at(-1)!.messages.at(-1)!.content;
}

test('a message carries its text, then its attachments as data parts in the order added', async () => {
  const posts: Array<{ messages: Array<{ content: unknown }> }> = [];
  const user = await openChat(posts);
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message Mira' });
  await waitFor(() => expect(field.disabled).toBe(false));
  const picker = document.querySelector<HTMLInputElement>('input[type=file]')!;
  await user.upload(picker, [
    new File(['hello\n'], 'notes.txt', { type: 'text/plain' }),
    new File([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])], 'dot.gif', {
      type: 'image/gif',
    }),
  ]);
  await screen.findByRole('button', { name: 'Remove dot.gif' });
  await user.type(field, 'Two files{Enter}');
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(newestContent(posts)).toEqual([
    { type: 'text', content: 'Two files' },
    {
      type: 'document',
      source: { type: 'data', value: btoa('hello\n'), mimeType: 'text/plain' },
      metadata: { name: 'notes.txt' },
    },
    {
      type: 'image',
      source: { type: 'data', value: btoa('GIF89a'), mimeType: 'image/gif' },
      metadata: { name: 'dot.gif' },
    },
  ]);
  await screen.findByText('Another device started a Run.');
  expect(field.value).toBe('Two files');
  expect(
    within(screen.getByRole('list', { name: 'Attachments' })).getAllByRole('listitem'),
  ).toHaveLength(2);
});

test('Send again resends the stored attachments as url parts', async () => {
  const posts: Array<{ messages: Array<{ content: unknown }> }> = [];
  const user = await openChat(posts);
  await user.click(await screen.findByRole('button', { name: 'Send again' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(newestContent(posts)).toEqual([
    {
      type: 'image',
      source: { type: 'url', value: `/api/attachments/${shotId}` },
      metadata: { name: stored[0].name },
    },
    {
      type: 'document',
      source: { type: 'url', value: `/api/attachments/${logId}` },
      metadata: { name: 'cliproxy.log' },
    },
  ]);
});

test('an attachment-titled Thread keeps its extension in the list and names the page', async () => {
  await openChat([]);
  const list = await screen.findByRole('navigation', { name: 'Threads' });
  const row = within(list).getByRole('link', { name: /Screenshot 2026-12-13/ });
  const label = row.querySelector('.middle-cut')!;
  expect(label.textContent).toBe('Screenshot 2026-12-13 at 09.41.png');
  expect(label.lastElementChild?.textContent).toBe('.png');
  expect(
    screen.getByRole('heading', { level: 1, name: 'Screenshot 2026-12-13 at 09.41.png' }),
  ).toBeTruthy();
});

test('a file still being read when the message is sent stays in the draft', async () => {
  const { act } = await import('@testing-library/react');
  const posts: Array<{ messages: Array<{ content: unknown }> }> = [];
  const user = await openChat(posts);
  const normalFetch = globalThis.fetch;
  const reply = deferred<Response>();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/chat') {
      posts.push(JSON.parse(String(init?.body)));
      return reply.promise;
    }
    return normalFetch(url, init);
  });
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message Mira' });
  await waitFor(() => expect(field.disabled).toBe(false));
  await user.type(field, 'See attached.');
  const picker = document.querySelector<HTMLInputElement>('input[type=file]')!;
  const file = new File(['Release notes'], 'notes.txt', { type: 'text/plain' });
  const bytes = await file.arrayBuffer();
  const gate = deferred<ArrayBuffer>();
  vi.spyOn(file, 'arrayBuffer').mockReturnValueOnce(gate.promise);
  await user.upload(picker, file);
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  await act(async () => gate.resolve(bytes));
  await screen.findByRole('list', { name: 'Attachments' });
  await act(async () => reply.resolve(new Response(null, { status: 200 })));
  await waitFor(() => expect(field.value).toBe(''));
  expect(newestContent(posts)).toBe('See attached.');
  expect(screen.getByRole('button', { name: 'Remove notes.txt' })).toBeTruthy();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
