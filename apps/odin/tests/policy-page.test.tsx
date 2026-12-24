// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { ExchangeApproval } from '@odin/core';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { clock } from '../src/components/chat/status.tsx';
import type { PolicyView, Verdict } from '../src/policy-api.ts';
import { openChat } from './chat-fixture.tsx';
import { setupPopups } from './popup-fixture.ts';
import { sampleSettings } from './settings-fixture.ts';

// The Policy page in Settings (apps/odin/DESIGN.md, "Policy"), against a
// stand-in server for its endpoints.

beforeAll(() => {
  setupPopups();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const defaults: PolicyView['defaults'] = [
  { row: 'owner-read', principal: 'owner', toolClass: 'read', outcome: 'allow' },
  {
    row: 'owner-reversible-scoped',
    principal: 'owner',
    toolClass: 'reversible-scoped',
    outcome: 'allow',
  },
  { row: 'owner-consequential', principal: 'owner', toolClass: 'consequential', outcome: 'review' },
  { row: 'any-read', toolClass: 'read', outcome: 'allow' },
  { row: 'any-other', outcome: 'ask' },
];

function policy(over: Partial<PolicyView> = {}): PolicyView {
  return {
    revision: 'rev-1',
    source: 'file',
    recordedAt: '2026-12-18T09:00:00.000Z',
    rules: [
      { rule: 1, principal: 'owner', tool: 'delete_thread', outcome: 'ask' },
      { rule: 2, principal: 'schedule', tool: 'mimir_create_task', outcome: 'allow' },
      { rule: 3, principal: { schedule: 'disk' }, toolClass: 'consequential', outcome: 'deny' },
    ],
    defaults,
    tools: [
      { name: 'delete_thread', toolClass: 'consequential' },
      { name: 'mimir_create_task', toolClass: 'reversible-scoped', connection: 'mimir' },
    ],
    schedules: [{ id: 'disk', name: 'Disk check' }],
    callers: ['mimir on asgard'],
    ...over,
  };
}

const unreadable = {
  rule: 4,
  problem:
    'names the Tool class "destructive", which is not read, reversible-scoped or consequential',
  written: '{"toolClass":"destructive","outcome":"deny"}',
};

const today = new Date();
today.setHours(10, 42, 0, 0);
const verdicts: ReadonlyArray<Verdict> = [
  {
    at: today.toISOString(),
    tool: 'mimir_create_task',
    toolClass: 'reversible-scoped',
    verdict: 'ask',
    reason: 'It files a task on another project’s board, and nothing in this Thread asked for one.',
    failure: null,
    principal: 'owner',
    threadId: 'one',
    threadTitle: 'Fleet restart plan',
  },
  {
    at: today.toISOString(),
    tool: 'ops_restart_service',
    toolClass: 'consequential',
    verdict: 'run',
    reason: 'Restarting the log shipper is the fix the instructions name.',
    failure: null,
    principal: { schedule: 'disk' },
    scheduleId: 'disk',
    executionId: 'x1',
    scheduleName: 'Disk check',
    dueAt: today.toISOString(),
  },
];

interface Server {
  view: PolicyView;
  verdicts?: ReadonlyArray<Verdict>;
  threads?: unknown;
  save?: (body: { revision: string; rules: unknown }) => Response | Promise<Response>;
}

function serve(server: Server) {
  const posts: Array<{ revision: string; rules: unknown }> = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://odin.test');
    if (url.pathname === '/api/threads') {
      return Response.json(server.threads ?? { topics: [], threads: [], transcript: [] });
    }
    if (url.pathname === '/api/agent/settings') {
      return Response.json(sampleSettings);
    }
    if (url.pathname === '/api/policy' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return server.save ? server.save(body) : Response.json(server.view);
    }
    if (url.pathname === '/api/policy') {
      return Response.json(server.view);
    }
    if (url.pathname === '/api/policy/verdicts') {
      return Response.json({ verdicts: server.verdicts ?? [] });
    }
    return Response.json({ error: 'Not part of this test.' }, { status: 404 });
  });
  return posts;
}

const indexRow = () => screen.findByRole('link', { name: /^Policy/ });
const rule = (name: RegExp) => screen.findByRole('button', { name });
const saveButton = () => screen.findByRole<HTMLButtonElement>('button', { name: 'Save' });

test('each rule reads as one sentence, the defaults as one per Principal, and the index sums them up', async () => {
  serve({ view: policy() });
  await openChat({ url: '/chat?settings=policy' });
  expect(await screen.findByRole('heading', { level: 1, name: 'Policy' })).toBeTruthy();
  expect(await rule(/^For you in chat, delete_thread asks you first\.$/)).toBeTruthy();
  expect(await rule(/^For any Schedule, mimir_create_task runs without asking\.$/)).toBeTruthy();
  expect(await rule(/^For Disk check, a Schedule, consequential tools never run\.$/)).toBeTruthy();
  const defaultsBlock = screen.getByRole('region', { name: 'When no rule matches' });
  expect(
    within(defaultsBlock)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([
    'For you in chat, reads and reversible and scoped tools run; consequential tools go to the Judge.',
    'For anyone else, reads run and everything else asks you first.',
  ]);
  expect((await indexRow()).textContent).toContain('3 rules · the rest by the defaults');
  expect((await indexRow()).getAttribute('aria-current')).toBe('page');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('a rule opens in place, and editing its outcome marks it and the index as edited', async () => {
  serve({ view: policy() });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread/));
  const who = await screen.findByRole('combobox', { name: 'Who' });
  expect(who.textContent).toContain('You, in chat');
  const tool = screen.getByRole<HTMLInputElement>('combobox', { name: 'Tool' });
  expect(tool.value).toBe('delete_thread');
  expect(screen.getByText('Consequential tool from Odin’s own tools.')).toBeTruthy();
  await user.click(screen.getByRole('radio', { name: 'Review' }));
  expect(
    await rule(/^For you in chat, delete_thread goes to the Judge\.Edited, not saved/),
  ).toBeTruthy();
  expect((await indexRow()).textContent).toContain('Edited, not saved');
  await user.click(screen.getByRole('radio', { name: 'Ask' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  expect((await indexRow()).textContent).toContain('3 rules');
});

test('Who and Tool change the sentence, and Tool takes a Tool class or a typed name', async () => {
  serve({ view: policy() });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread/));
  await user.click(await screen.findByRole('combobox', { name: 'Who' }));
  await user.click(await screen.findByRole('option', { name: 'Disk check, a Schedule' }));
  expect(await rule(/^For Disk check, a Schedule, delete_thread asks you first\./)).toBeTruthy();
  const tool = screen.getByRole<HTMLInputElement>('combobox', { name: 'Tool' });
  await user.click(screen.getByRole('button', { name: 'Show tools' }));
  await user.click(await screen.findByRole('option', { name: 'Consequential tools' }));
  expect(
    await rule(/^For Disk check, a Schedule, consequential tools ask you first\./),
  ).toBeTruthy();
  await user.clear(tool);
  await user.type(tool, 'ops_reboot{Enter}');
  expect(await rule(/^For Disk check, a Schedule, ops_reboot asks you first\./)).toBeTruthy();
  expect(
    screen.getByText('No tool by this name is offered now. The rule applies once one is.'),
  ).toBeTruthy();
});

test('Who lists each named Caller and Trigger the table holds', async () => {
  serve({
    view: policy({
      rules: [
        { rule: 1, principal: 'owner', tool: 'delete_thread', outcome: 'ask' },
        { rule: 2, principal: { caller: 'ci' }, toolClass: 'consequential', outcome: 'deny' },
        { rule: 3, principal: { trigger: 'deploy' }, toolClass: 'read', outcome: 'allow' },
      ],
    }),
  });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread/));
  await user.click(await screen.findByRole('combobox', { name: 'Who' }));
  const names = (await screen.findAllByRole('option')).map((option) => option.textContent);
  expect(names).toContain('ci, a Caller');
  expect(names).toContain('deploy, a Trigger');
});

test('leaving the Tool box without Enter or a chosen option keeps the rule’s tool', async () => {
  serve({ view: policy() });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For Disk check, a Schedule, consequential tools never run\.$/));
  const tool = screen.getByRole<HTMLInputElement>('combobox', { name: 'Tool' });
  await user.type(tool, 'x{Backspace}');
  await user.tab();
  await user.clear(tool);
  await user.type(tool, 'conseq');
  await user.tab();
  expect(await rule(/^For Disk check, a Schedule, consequential tools never run\.$/)).toBeTruthy();
  expect(tool.value).toBe('Consequential tools');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('a new rule needs an outcome to save, and removing rules drafts the change', async () => {
  serve({ view: policy() });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await screen.findByRole('button', { name: 'Add a rule' }));
  expect(
    await rule(/^For you in chat, every tool: choose what happens\.New, not saved/),
  ).toBeTruthy();
  expect((await saveButton()).disabled).toBe(true);
  expect(screen.getByText('Choose what happens for every tool to save.')).toBeTruthy();
  await user.click(screen.getByRole('radio', { name: 'Deny' }));
  expect((await saveButton()).disabled).toBe(false);
  expect(screen.queryByText(/to save\.$/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Remove rule' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: /every tool/ })).toBeNull());
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

  await user.click(await rule(/^For any Schedule, mimir_create_task/));
  await user.click(screen.getByRole('button', { name: 'Remove rule' }));
  expect(screen.queryByRole('button', { name: /^For any Schedule/ })).toBeNull();
  expect((await saveButton()).disabled).toBe(false);
  expect((await indexRow()).textContent).toContain('Edited, not saved');
});

test('Save sends the whole list from the loaded revision, shows Saving… and then when it saved', async () => {
  let open: ((response: Response) => void) | undefined;
  const saved = policy({
    revision: 'rev-2',
    source: 'owner',
    rules: [{ rule: 1, principal: 'owner', tool: 'delete_thread', outcome: 'review' }],
  });
  const posts = serve({
    view: policy(),
    save: () =>
      new Promise<Response>((resolve) => {
        open = resolve;
      }),
  });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread/));
  await user.click(screen.getByRole('radio', { name: 'Review' }));
  await user.click(await rule(/^For any Schedule/));
  await user.click(screen.getByRole('button', { name: 'Remove rule' }));
  await user.click(await rule(/^For Disk check/));
  await user.click(screen.getByRole('button', { name: 'Remove rule' }));
  await user.click(await saveButton());
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeTruthy();
  expect((await indexRow()).textContent).toContain('Saving…');
  expect(posts).toEqual([
    {
      revision: 'rev-1',
      rules: [{ principal: 'owner', tool: 'delete_thread', outcome: 'review' }],
    },
  ]);
  open?.(Response.json(saved));
  expect(
    await screen.findByText(
      `Saved at ${clock(new Date().toISOString())}. The next tool call follows these rules.`,
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect((await indexRow()).textContent).toContain('1 rule · the rest by the defaults');
});

test('keyboard focus stays on the page after a successful Save', async () => {
  serve({ view: policy() });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For Disk check, a Schedule/));
  await user.click(screen.getByRole('radio', { name: 'Review' }));
  (await saveButton()).focus();
  await user.keyboard('{Enter}');
  await screen.findByText(/^Saved at /);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a rule' }));
});

test('a save refused as stale keeps the draft, turns Save off and leaves Discard to load the new rules', async () => {
  const server: Server = {
    view: policy(),
    save: () =>
      Response.json(
        { error: 'The Policy changed since this page loaded it, so nothing was saved.' },
        { status: 409 },
      ),
  };
  serve(server);
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread/));
  await user.click(screen.getByRole('radio', { name: 'Allow' }));
  await user.click(await saveButton());
  expect(
    await screen.findByText(/Not saved\. Another device saved the Policy after you opened it/),
  ).toBeTruthy();
  expect((await saveButton()).disabled).toBe(true);
  expect((await indexRow()).textContent).toContain('Not saved, changed elsewhere');
  expect(await rule(/delete_thread runs without asking\.Edited, not saved/)).toBeTruthy();
  await user.click(screen.getByRole('radio', { name: 'Deny' }));
  expect((await saveButton()).disabled).toBe(true);
  server.view = policy({ revision: 'rev-2', rules: [] });
  await user.click(screen.getByRole('button', { name: 'Discard' }));
  expect(
    await screen.findByText('No rules yet, so the defaults below decide every call.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect((await indexRow()).textContent).toContain('No rules · the defaults decide');
});

test('a rule the server refuses is named in place, and the index says the rule was refused', async () => {
  serve({
    view: policy(),
    save: () =>
      Response.json(
        {
          error: 'Rule 2 cannot be read: it names a tool that is not a name. Nothing was saved.',
          rule: 2,
        },
        { status: 400 },
      ),
  });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For any Schedule, mimir_create_task/));
  await user.click(screen.getByRole('radio', { name: 'Ask' }));
  await user.click(await saveButton());
  expect(
    await rule(/^For any Schedule, mimir_create_task asks you first\.Not saved, rule refused/),
  ).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBe(
    'Rule 2 cannot be read: it names a tool that is not a name. Nothing was saved.',
  );
  expect((await indexRow()).textContent).toContain('Not saved, rule refused');
  expect((await saveButton()).disabled).toBe(false);
});

test('a rule the server can’t read has its own block until it is removed or replaced', async () => {
  const view = policy({ rules: [...policy().rules, unreadable] });
  const posts = serve({ view });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  const block = await screen.findByRole('region', {
    name: 'Rule 4 from the setup file can’t be read',
  });
  expect(block.textContent).toContain(
    'It names the Tool class “destructive”, which is not read, reversible and scoped, or consequential.',
  );
  expect(block.textContent).toContain('{"toolClass":"destructive","outcome":"deny"}');
  expect(block.textContent).toContain(
    'Until you fix it, calls that would run or go to the Judge ask you first, except reads in your chats and Schedules. Direct calls are refused. Denied calls stay denied.',
  );
  expect((await indexRow()).textContent).toContain('1 rule can’t be read');

  await user.click(await rule(/^For you in chat, delete_thread/));
  await user.click(screen.getByRole('radio', { name: 'Deny' }));
  expect((await indexRow()).textContent).toContain('Edited, not saved');
  expect((await saveButton()).disabled).toBe(true);
  expect(screen.getByText('Remove or replace rule 4 to save.')).toBeTruthy();

  await user.click(within(block).getByRole('button', { name: 'Remove it' }));
  expect(await screen.findByText('Rule 4 from the setup file goes when you save.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: /can’t be read/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  const back = await screen.findByRole('region', {
    name: 'Rule 4 from the setup file can’t be read',
  });

  await user.click(within(back).getByRole('button', { name: 'Replace it with a rule' }));
  expect(await screen.findByText('Rule 4 from the setup file goes when you save.')).toBeTruthy();
  expect(
    await rule(/^For you in chat, every tool: choose what happens\.New, not saved/),
  ).toBeTruthy();
  await user.click(screen.getByRole('radio', { name: 'Ask' }));
  await user.click(await saveButton());
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]?.rules).toEqual([
    { principal: 'owner', tool: 'delete_thread', outcome: 'deny' },
    { principal: 'schedule', tool: 'mimir_create_task', outcome: 'allow' },
    { principal: { schedule: 'disk' }, toolClass: 'consequential', outcome: 'deny' },
    { principal: 'owner', outcome: 'ask' },
  ]);
});

test('a draft survives leaving the page and comes back with its markers', async () => {
  serve({ view: policy() });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread/));
  await user.click(screen.getByRole('radio', { name: 'Allow' }));
  await user.click(await screen.findByRole('link', { name: /^Identity/ }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Identity' })).toBeTruthy();
  expect((await indexRow()).textContent).toContain('Edited, not saved');
  await user.click(await indexRow());
  expect(await rule(/delete_thread runs without asking\.Edited, not saved/)).toBeTruthy();
  expect((await saveButton()).disabled).toBe(false);
});

test('Recent verdicts name where each call was made, and Make a rule opens a new rule for its tool and Principal', async () => {
  serve({ view: policy(), verdicts });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  const list = await screen.findByRole('region', { name: 'Recent verdicts' });
  const items = await within(list).findAllByRole('listitem');
  expect(items[0]?.textContent).toContain('mimir_create_taskAsked you');
  expect(
    within(items[0]).getByRole('link', { name: 'Fleet restart plan' }).getAttribute('href'),
  ).toContain('thread=one');
  const run = within(items[1]).getByRole('link', {
    name: `Disk check, run at ${clock(today.toISOString())}`,
  });
  expect(run.getAttribute('href')).toMatch(/schedule=disk.*page=run.*run=x1/);
  await user.click(within(items[1]).getByRole('button', { name: /^Make a rule/ }));
  const opened = await rule(
    /^For Disk check, a Schedule, ops_restart_service: choose what happens\.New, not saved/,
  );
  expect(opened.getAttribute('aria-expanded')).toBe('true');
  await waitFor(() => expect(document.activeElement).toBe(opened));
  expect(screen.getByText('Choose what happens for ops_restart_service to save.')).toBeTruthy();
  await user.click(within(items[0]).getByRole('button', { name: /^Make a rule/ }));
  expect(await rule(/^For you in chat, mimir_create_task: choose what happens\./)).toBeTruthy();
  await user.click(within(items[0]).getByRole('button', { name: /^Make a rule/ }));
  expect(screen.getAllByRole('button', { name: /mimir_create_task: choose/ })).toHaveLength(1);
});

test('Make a rule waits while a save is pending, and a fold’s request opens its rule once the save returns', async () => {
  let open: ((response: Response) => void) | undefined;
  serve({
    view: policy(),
    verdicts,
    save: () =>
      new Promise<Response>((resolve) => {
        open = resolve;
      }),
  });
  const { user, router } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread/));
  await user.click(screen.getByRole('radio', { name: 'Review' }));
  await user.click(await saveButton());
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeTruthy();
  const make = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Make a rule for ops_restart_service',
  });
  expect(make.disabled).toBe(true);
  await router.navigate({
    to: '/chat',
    search: { settings: 'policy', draftTool: 'lab_disk_usage', draftSchedule: 'disk' },
  });
  open?.(
    Response.json(
      policy({
        revision: 'rev-2',
        rules: [{ rule: 1, principal: 'owner', tool: 'delete_thread', outcome: 'review' }],
      }),
    ),
  );
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Saving…' })).toBeNull());
  expect(
    await rule(/^For Disk check, a Schedule, lab_disk_usage: choose what happens\.New, not saved/),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', { name: /^For you in chat, delete_thread goes to the Judge\.$/ }),
  ).toBeTruthy();
  await waitFor(() => expect(router.state.location.search).toEqual({ settings: 'policy' }));
});

test('with no verdicts the section says what will show there', async () => {
  serve({ view: policy() });
  await openChat({ url: '/chat?settings=policy' });
  expect(
    await screen.findByText(
      'No verdicts yet. When the Judge reads a call, its verdict shows here.',
    ),
  ).toBeTruthy();
});

test('the address a fold links to opens a new rule for the tool and the Schedule, then leaves the address', async () => {
  serve({ view: policy() });
  const { router } = await openChat({
    url: '/chat?settings=policy&draftTool=lab_disk_usage&draftSchedule=disk',
  });
  expect(
    await rule(/^For Disk check, a Schedule, lab_disk_usage: choose what happens\.New, not saved/),
  ).toBeTruthy();
  await waitFor(() => expect(router.state.location.search).toEqual({ settings: 'policy' }));
  expect(screen.getAllByRole('button', { name: /lab_disk_usage: choose/ })).toHaveLength(1);
});

const asked = (over: Partial<ExchangeApproval>): ExchangeApproval => ({
  id: 'a1',
  toolCallId: 'call-1',
  toolName: 'mimir_create_task',
  request: 'Create the task “Rotate the backup keys” on the ops board?',
  approve: 'Create it',
  deny: 'Don’t create it',
  why: { source: 'judge', reason: 'It files a task on another project’s board.' },
  requestedAt: today.toISOString(),
  answeredAt: today.toISOString(),
  afterReplies: 0,
  state: 'approved',
  ...over,
});

function threadWith(approvals: ReadonlyArray<ExchangeApproval>) {
  const latest = {
    status: 'completed',
    runId: 'r1',
    liveOutput: 'r1',
    text: 'Plan the rotation',
    attachments: [],
    inputId: 'i1',
    startedAt: today.toISOString(),
    endedAt: today.toISOString(),
    approvals,
  };
  return {
    topics: [],
    threads: [
      {
        pinned: false,
        settledAt: null,
        topicId: null,
        threadId: 'one',
        title: 'Plan the rotation',
        titleFromAttachment: false,
        activityAt: today.toISOString(),
        latest,
      },
    ],
    transcript: [{ ...latest, replies: ['Done.'] }],
  };
}

test('an answered Policy or Judge ask links to a new rule for its tool; an ask of the owner’s choice does not', async () => {
  serve({
    view: policy(),
    threads: threadWith([
      asked({}),
      asked({
        id: 'a2',
        toolCallId: 'call-2',
        toolName: 'move_thread',
        why: {
          source: 'policy',
          rule: { source: 'default', row: 'owner-consequential' },
          raisedForUnreadableRule: false,
        },
      }),
      asked({
        id: 'a3',
        toolCallId: 'call-3',
        toolName: 'rename_thread',
        why: { source: 'owner-choice', choice: 'title' },
      }),
    ]),
  });
  const { user, router } = await openChat({ url: '/chat?thread=one' });
  for (const name of [
    /You approved mimir_create_task/,
    /You approved move_thread/,
    /You approved rename_thread/,
  ]) {
    await user.click(await screen.findByRole('button', { name }));
  }
  const links = screen.getAllByRole('link', { name: 'Make a rule for this tool' });
  expect(links).toHaveLength(2);
  await user.click(links[0]);
  const opened = await rule(
    /^For you in chat, mimir_create_task: choose what happens\.New, not saved/,
  );
  expect(opened.getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ thread: 'one', settings: 'policy' }),
  );
  expect(screen.queryByRole('button', { name: 'Saving…' })).toBeNull();
});

test('a missing Connection keeps its Workspace warning through edits without promising access', async () => {
  const scoped = { principal: 'schedule', tool: 'lab_send', workspace: 'sandbox' } as const;
  const posts = serve({
    view: policy({ rules: [{ rule: 1, ...scoped, outcome: 'allow' }] }),
    save: () => Response.json(policy({ rules: [{ rule: 1, ...scoped, outcome: 'deny' }] })),
  });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  const trigger = await rule(/^For any Schedule, this rule can’t authorize lab_send/);
  const warning = 'Odin can’t apply Allow to “sandbox” until it can check the Workspace.';
  expect(trigger.textContent).toContain(warning);
  expect(screen.queryByText(/most specific one decides|Any rule above outranks/)).toBeNull();
  await user.click(trigger);
  expect(trigger.textContent).toContain(warning);
  expect(screen.getByText('No tool by this name is offered now.')).toBeTruthy();
  expect(
    screen.getByText('Grants no extra access. Other rules and defaults still decide.'),
  ).toBeTruthy();
  for (const [choice, effect] of [
    ['Review', 'goes to the Judge unless it needs your Approval or is denied'],
    ['Ask', 'asks you first unless denied'],
    ['Deny', 'never runs'],
  ] as const) {
    await user.click(screen.getByRole('radio', { name: choice }));
    expect(trigger.textContent).toContain(`lab_send ${effect}.`);
    expect(trigger.textContent).toContain(
      'applies everywhere until Odin can check the Workspace “sandbox”.',
    );
    expect(trigger.textContent).toContain('Edited, not saved');
  }
  await user.click(await saveButton());
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  expect(posts).toEqual([{ revision: 'rev-1', rules: [{ ...scoped, outcome: 'deny' }] }]);
  expect(trigger.textContent).toContain('This denial applies everywhere');
});

test('Who lists each paired Caller by name', async () => {
  const posts = serve({ view: policy() });
  const { user } = await openChat({ url: '/chat?settings=policy' });
  await user.click(await rule(/^For you in chat, delete_thread asks you first\.$/));
  await user.click(await screen.findByRole('combobox', { name: 'Who' }));
  await user.click(await screen.findByRole('option', { name: 'mimir on asgard, a Caller' }));
  await user.click(await saveButton());
  expect(posts[0]?.rules).toContainEqual({
    principal: { caller: 'mimir on asgard' },
    tool: 'delete_thread',
    outcome: 'ask',
  });
});
