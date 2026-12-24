// @vitest-environment jsdom
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { openChat } from './chat-fixture.tsx';
import { setupPopups } from './popup-fixture.ts';

beforeAll(setupPopups);
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const stamp = '2026-12-12T10:30:00Z';
const run = {
  status: 'thinking',
  runId: 'run-7',
  liveOutput: 'run-7',
  text: 'Tell me a story.',
  attachments: [],
  inputId: 'input-7',
  startedAt: stamp,
};

/** The server's view of the open Thread, with its Run once the server reports it. */
function view(reported: boolean) {
  return Response.json({
    topics: [],
    threads: [
      {
        threadId: 'one',
        pinned: false,
        settledAt: null,
        topicId: null,
        title: 'Stories',
        titleFromAttachment: false,
        activityAt: stamp,
        ...(reported && { latest: run }),
      },
    ],
    transcript: reported ? [{ ...run, replies: [] }] : [],
  });
}

test('Stop is offered once the server reports the Run, stops that Run, and a refusal is shown', async () => {
  const refusal = 'Thread store: Failed to execute statement';
  const stops: Array<unknown> = [];
  let reported = false;
  let answerSend: ((response: Response) => void) | undefined;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/chat') {
      return new Promise<Response>((resolve) => {
        answerSend = resolve;
      });
    }
    if (url === '/api/chat/cancel') {
      stops.push(JSON.parse(String(init?.body)));
      return Response.json({ error: refusal }, { status: 500 });
    }
    // The Run's live output stays open while the Run runs.
    if (url.startsWith('/api/chat?')) {
      return new Promise<Response>(() => {});
    }
    return view(reported);
  });

  const { user } = await openChat();
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message Mira' });
  await waitFor(() => expect(field.disabled).toBe(false));
  await user.type(field, run.text);
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(answerSend).toBeDefined());

  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();

  reported = true;
  await act(async () => answerSend?.(new Response(null, { status: 200 })));
  await user.click(await screen.findByRole('button', { name: 'Stop' }));

  await screen.findByText(refusal);
  expect(stops).toEqual([{ threadId: 'one', runId: 'run-7' }]);
});
