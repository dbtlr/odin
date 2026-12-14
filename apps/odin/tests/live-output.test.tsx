// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { openChat } from './chat-fixture.tsx';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** A Run that a restart cut off, continued under its own id with a new live output. */
const continued = {
  inputId: 'i1',
  text: 'Were you cut off?',
  attachments: [],
  runId: 'r1',
  liveOutput: 'o2',
  startedAt: '2026-12-14T09:00:00.000Z',
  restartedAt: '2026-12-14T09:01:00.000Z',
  status: 'thinking',
};

/** Server-Sent Events for a reply that streams `text` and finishes. */
function liveReply(text: string): Response {
  const events = [
    { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant', timestamp: 0 },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: text, timestamp: 0 },
  ];
  const body = events.map((event, index) => `id: ${index}\ndata: ${JSON.stringify(event)}\n\n`);
  return new Response(body.join(''), { headers: { 'content-type': 'text/event-stream' } });
}

test('the chat page follows the live output that the Thread names for its running Run', async () => {
  const joined: Array<string> = [];
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(input, 'http://odin');
    if (url.pathname === '/api/chat') {
      joined.push(url.searchParams.get('runId') ?? '');
      return liveReply('Continuing after the restart.');
    }
    return Response.json({
      topics: [],
      threads: [
        {
          threadId: 'one',
          topicId: null,
          pinned: false,
          settledAt: null,
          title: continued.text,
          titleFromAttachment: false,
          activityAt: continued.restartedAt,
          latest: continued,
        },
      ],
      transcript: [{ ...continued, replies: [] }],
    });
  });

  await openChat();

  expect(await screen.findByText('Continuing after the restart.')).toBeTruthy();
  expect(joined[0]).toBe('o2');
});
