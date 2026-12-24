// @vitest-environment jsdom
import type { TranscriptEntry } from '@odin/core';
import { createAgent } from '@ui-sdk/react/agent';
import { within, screen, waitFor, cleanup } from '@testing-library/react';
import { setupPopups } from './popup-fixture.ts';
import { beforeAll, afterEach, expect, test, vi } from 'vite-plus/test';
import { openChat as open } from './chat-fixture.tsx';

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
  liveOutput: 'r1',
  text: 'First question',
  attachments: [],
  inputId: 'i1',
  startedAt: stamp,
  endedAt: stamp,
};
function snapshot(status: string = 'stopped', details: Pick<TranscriptEntry, 'compactions'> = {}) {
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
      latest: {
        ...latest,
        status,
        runId: 'r2',
        liveOutput: 'r2',
        inputId: 'i2',
        text: 'Follow-up',
      },
    },
  ];
  return Response.json({
    topics: [{ id: 'fleet', name: 'Fleet', revision: 'r', members: 2 }],
    threads,
    transcript: [{ ...latest, replies: ['First answer'], ...details }],
  });
}
async function openChat(firstUse = false) {
  return (await open({ firstUse })).user;
}
test.each([200, 50])(
  'a delivered report follows the reader only at the bottom (scrollTop %s)',
  async (top) => {
    let delivered = false;
    const report = {
      scheduleId: 'check',
      scheduleName: 'Disk check',
      executionId: 'x1',
      author: 'scheduler',
      deliveredAt: stamp,
      ranAt: stamp,
      rule: null,
      text: 'Cache result',
      afterInput: latest.inputId,
    };
    vi.stubGlobal('fetch', async () =>
      Response.json({ ...(await snapshot().json()), reports: delivered ? [report] : [] }),
    );
    await openChat();
    const reading = (await screen.findByText('First answer')).closest('.reading')!;
    Object.defineProperties(reading, {
      scrollHeight: { get: () => (delivered ? 800 : 600) },
      clientHeight: { value: 400 },
    });
    reading.scrollTop = top;
    reading.dispatchEvent(new Event('scroll'));
    delivered = true;
    window.dispatchEvent(new Event('focus'));
    await screen.findByText('Cache result');
    expect(reading.scrollTop).toBe(top === 200 ? reading.scrollHeight : top);
  },
);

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
  expect(
    within(screen.getByRole('navigation', { name: 'Threads' })).getAllByRole('link'),
  ).toHaveLength(2);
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
  // One of the two is a Thread the list does not show yet.
  expect(screen.getByText(/2 Threads will move to Unfiled/)).toBeTruthy();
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

/** Serves the snapshot, answering each filing POST with `answer` and keeping its body. */
function serveEdits(answer: () => Response = () => Response.json({})) {
  const edits: Array<unknown> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init?.method === 'POST') {
      edits.push(JSON.parse(String(init.body)));
      return answer();
    }
    return snapshot();
  });
  return edits;
}
async function openRenameThread() {
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'Thread menu' }));
  await user.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rename Thread' }),
  );
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Thread title' });
  return { user, field };
}

test('Rename Thread opens its editor in the menu with the title focused and selected', async () => {
  serveEdits();
  const { field } = await openRenameThread();
  expect(within(screen.getByRole('dialog')).getByText('Rename Thread')).toBeTruthy();
  expect(field.value).toBe('First question');
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'First question'.length]);
});

test('Enter saves the title and returns to the menu, titled with it and focused on Rename Thread', async () => {
  const edits = serveEdits();
  const { user, field } = await openRenameThread();
  await user.clear(field);
  await user.type(field, '  Fleet plan {Enter}');
  await waitFor(() =>
    expect(edits).toEqual([{ action: 'renameThread', threadId: 'one', title: 'Fleet plan' }]),
  );
  const menu = screen.getByRole('dialog');
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(menu).getByRole('button', { name: 'Rename Thread' }),
    ),
  );
  expect(within(menu).getByText('Fleet plan')).toBeTruthy();
});

test('Save title is off while the title is blank, and Discard returns to the menu without saving', async () => {
  const edits = serveEdits();
  const { user, field } = await openRenameThread();
  await user.clear(field);
  await user.type(field, '   ');
  expect(screen.getByRole('button', { name: 'Save title' }).hasAttribute('disabled')).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Discard' }));
  const rename = await within(screen.getByRole('dialog')).findByRole('button', {
    name: 'Rename Thread',
  });
  await waitFor(() => expect(document.activeElement).toBe(rename));
  expect(edits).toEqual([]);
});

test('an unchanged title returns to the menu and records nothing', async () => {
  const edits = serveEdits();
  const { user } = await openRenameThread();
  await user.keyboard('{Enter}');
  await within(screen.getByRole('dialog')).findByRole('button', { name: 'Rename Thread' });
  expect(edits).toEqual([]);
});

test('a pasted line break becomes a space', async () => {
  serveEdits();
  const { user, field } = await openRenameThread();
  await user.clear(field);
  await user.paste('Fleet\r\nrestart\nplan');
  expect(field.value).toBe('Fleet restart plan');
});

test('a title that came from a first message with a tab can be edited and saved', async () => {
  const edits: Array<unknown> = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init?.method === 'POST') {
      edits.push(JSON.parse(String(init.body)));
      return Response.json({});
    }
    const view = await snapshot().json();
    view.threads[0].title = 'Name\tStatus of hosts';
    return Response.json(view);
  });
  const { user, field } = await openRenameThread();
  await user.type(field, ' today', { initialSelectionStart: field.value.length });
  await user.click(screen.getByRole('button', { name: 'Save title' }));
  await waitFor(() =>
    expect(edits).toEqual([
      { action: 'renameThread', threadId: 'one', title: 'Name Status of hosts today' },
    ]),
  );
});

test('a control character pasted into a Topic name becomes a space', async () => {
  serveEdits();
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: 'All Threads' }));
  await user.click(await screen.findByRole('button', { name: 'Manage Fleet' }));
  await user.click(await screen.findByRole('button', { name: 'Rename Topic' }));
  const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Topic name' });
  await user.clear(field);
  await user.paste('Fleet\tops\u001bplan');
  expect(field.value).toBe('Fleet ops plan');
});

test('a refused rename keeps the edit and shows the server’s sentence', async () => {
  const sentence = 'Choose a single-line title of 1 to 80 characters.';
  serveEdits(() => Response.json({ error: sentence }, { status: 409 }));
  const { user, field } = await openRenameThread();
  await user.clear(field);
  await user.type(field, 'Fleet plan');
  await user.click(screen.getByRole('button', { name: 'Save title' }));
  expect((await within(screen.getByRole('dialog')).findByRole('alert')).textContent).toContain(
    sentence,
  );
  expect(field.value).toBe('Fleet plan');
  expect(field.getAttribute('aria-invalid')).toBe('true');
});

test('the Thread shows an Approval its owner’s title raised, with the sentence that says so', async () => {
  vi.stubGlobal('fetch', async () => {
    const view = await snapshot().json();
    const approval = {
      id: 'a1',
      toolCallId: 'c1',
      toolName: 'rename_thread',
      request: 'Rename this Thread to “Fleet”?',
      approve: 'Rename it',
      deny: 'Keep the title',
      why: { source: 'owner-choice', choice: 'title' },
      requestedAt: stamp,
      afterReplies: 0,
      state: 'waiting',
    };
    view.transcript = [
      { ...latest, status: 'waiting', endedAt: undefined, approvals: [approval], replies: [] },
    ];
    return Response.json(view);
  });
  await openChat();
  expect(
    await screen.findByText('You titled it yourself, so Mira asks before renaming it.'),
  ).toBeTruthy();
});

test('a reply’s details keep what a filing tool changed', async () => {
  vi.stubGlobal('fetch', async () => {
    const view = await snapshot().json();
    view.transcript[0].toolCalls = [
      {
        id: 'c1',
        name: 'rename_thread',
        startedAt: stamp,
        endedAt: stamp,
        outcome: 'returned',
        durationMs: 400,
        change: 'Renamed this Thread to “Fleet”',
      },
    ];
    return Response.json(view);
  });
  const user = await openChat();
  await user.click(await screen.findByRole('button', { name: /Replied in/ }));
  expect(await screen.findByText(/: Renamed this Thread to “Fleet”$/)).toBeTruthy();
});

test('opening reply details reveals the working brief fetched with the Thread', async () => {
  vi.stubGlobal('fetch', async () =>
    snapshot('completed', {
      compactions: [{ at: stamp, afterTools: 0, summary: 'Flag backups over 30 minutes.' }],
    }),
  );
  const user = await openChat();
  const fold = await screen.findByRole('button', { name: /Replied in/ });
  expect(screen.queryByText('Flag backups over 30 minutes.')).toBeNull();
  await user.click(fold);
  await screen.findByText(/^Finished at/);
  expect(screen.getByText(/^Summarized earlier messages at/)).toBeTruthy();
  expect(screen.getByText('Flag backups over 30 minutes.')).toBeTruthy();
});
