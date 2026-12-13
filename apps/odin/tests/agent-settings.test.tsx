// @vitest-environment jsdom
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { clock } from '../src/components/chat/status.tsx';
import { getRouter } from '../src/router.tsx';
import { Route } from '../src/routes/chat.tsx';
import type { AgentSettings as Settings } from '../src/components/settings/api.ts';
import { sampleSettings } from './settings-fixture.ts';

// jsdom lacks the popover and layout parts a Select opens with (ui-sdk testing guide).
beforeAll(() => {
  localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Fjord' }));
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  const noRects = document.createElement('div').getClientRects();
  Element.prototype.getClientRects = () => noRects;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const stamp = '2026-12-12T10:30:00Z';
const exchange = {
  status: 'stopped',
  runId: 'r1',
  text: 'First question',
  inputId: 'i1',
  startedAt: stamp,
  endedAt: stamp,
};

interface Server {
  settings: Settings;
  models: Record<string, ReadonlyArray<string> | { error: string }>;
  save?: (body: {
    section: string;
    revision: string;
    value: unknown;
  }) => Response | Promise<Response>;
  latest?: Omit<typeof exchange, 'endedAt'>;
}
function serve(server: Server) {
  const posts: Array<{ section: string; revision: string; value: unknown }> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/threads')) {
      const latest = server.latest ?? exchange;
      return Response.json({
        threads: [{ threadId: 'one', title: 'First question', activityAt: stamp, latest }],
        transcript: url.includes('threadId=one') ? [{ ...latest, replies: ['First answer'] }] : [],
      });
    }
    if (url === '/api/agent/settings' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return server.save ? server.save(body) : Response.json(server.settings);
    }
    if (url === '/api/agent/settings') {
      return Response.json(server.settings);
    }
    if (url.startsWith('/api/agent/models')) {
      const provider = new URL(url, 'http://odin').searchParams.get('provider') ?? '';
      const models = server.models[provider];
      return models === undefined || 'error' in models
        ? Response.json({ error: models?.error ?? 'Unknown provider.' }, { status: 502 })
        : Response.json({ models });
    }
    return new Response(null, { status: 404 });
  });
  return posts;
}

async function open(path: string, phone = false) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width') ? phone : !phone,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('scrollTo', vi.fn());
  const router = getRouter();
  router.update({ history: createMemoryHistory({ initialEntries: [path] }) });
  Route.options.loader = async () => ({
    name: 'Configured',
    initial: 'C',
    avatarUrl: undefined,
  });
  Object.assign(router.routeTree.options, { shellComponent: undefined });
  await router.load();
  render(<RouterProvider router={router} />);
  // File Input's native input has pointer-events: none.
  return userEvent.setup({ pointerEventsCheck: 0 });
}

const page = () => screen.getByRole('main');
const header = () => document.querySelector('.column header')?.textContent;
const row = (name: RegExp) => screen.findByRole('link', { name });

test('the gear opens Identity beside an index that sums up each section', async () => {
  serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?thread=one');
  await user.click(await screen.findByRole('button', { name: 'Settings' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Identity' })).toBeTruthy();
  expect((await row(/^Identity/)).textContent).toContain('odin');
  expect((await row(/^Model/)).textContent).toContain('claude-opus-5-5 on Fleet gateway');
  expect((await row(/^Status phrases/)).textContent).toContain('1 phrase for thinking');
  expect((await row(/^Instructions/)).textContent).toContain('Answer briefly.');
  expect((await row(/^Identity/)).getAttribute('aria-current')).toBe('page');
  const threads = screen.getByRole('link', { name: 'Threads, 1 need you' });
  expect(threads.getAttribute('aria-current')).toBeNull();
  expect(screen.queryByRole('textbox', { name: /Message/ })).toBeNull();
});

test('a name draft survives leaving settings, and saving renames the Agent at once', async () => {
  const renamed = { ...sampleSettings, identity: { ...sampleSettings.identity, name: 'Mira' } };
  const posts = serve({ settings: sampleSettings, models: {}, save: () => Response.json(renamed) });
  const user = await open('/chat?settings=identity');
  const name = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Name' });
  await waitFor(() => expect(name.value).toBe('odin'));
  await user.clear(name);
  await user.type(name, 'Mira');
  expect((await row(/^Identity/)).textContent).toContain('Edited, not saved');

  await user.click(screen.getByRole('link', { name: /^Threads/ }));
  await screen.findByRole('link', { name: /First question/ });
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  const kept = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Name' });
  expect(kept.value).toBe('Mira');

  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(posts).toEqual([{ section: 'identity', revision: 'a', value: { name: 'Mira' } }]);
  expect((await screen.findByRole('status')).textContent).toMatch(/^Saved at \d\d:\d\d\./);
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  await user.click(screen.getByRole('link', { name: /^Threads/ }));
  expect(within(page()).getAllByText('Mira').length).toBeGreaterThan(0);
});

test('a save refused as stale keeps the draft until Discard loads the current value', async () => {
  const server: Server = {
    settings: sampleSettings,
    models: {},
    save: () => {
      server.settings = {
        ...sampleSettings,
        revisions: { ...sampleSettings.revisions, instructions: 'b2' },
        instructions: 'Answer in German.',
      };
      return Response.json({ error: 'Another device saved Instructions first.' }, { status: 409 });
    },
  };
  const posts = serve(server);
  const user = await open('/chat?settings=instructions');
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Instructions' });
  await waitFor(() => expect(field.value).toBe('Answer briefly.'));
  await user.type(field, ' Use lists.');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Another device saved Instructions first.',
  );
  expect(field.value).toBe('Answer briefly. Use lists.');
  expect((await row(/^Instructions/)).textContent).toContain('Not saved');

  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(posts.at(-1)?.revision).toBe('b');

  await user.click(screen.getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(field.value).toBe('Answer in German.'));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('saving a model shows the check, then the server time of the passing check', async () => {
  let pass: ((response: Response) => void) | undefined;
  const check = new Promise<Response>((resolve) => {
    pass = resolve;
  });
  const checkedAt = '2026-12-13T11:42:00.000Z';
  const posts = serve({
    settings: sampleSettings,
    models: { 'Fleet gateway': ['claude-opus-5-5', 'claude-sonnet-5-5'], Default: ['gpt-6'] },
    save: () => check,
  });
  const user = await open('/chat?settings=model');
  expect((await screen.findByRole('status')).textContent).toContain(
    'Using claude-opus-5-5. Checked at ' + clock(sampleSettings.model.checkedAt) + '.',
  );
  await user.click(screen.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'claude-sonnet-5-5' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const checking = screen.getByRole<HTMLButtonElement>('button', { name: 'Checking model…' });
  expect(checking.disabled).toBe(true);
  expect((await row(/^Model/)).textContent).toContain('Checking model…');
  expect(posts[0]).toEqual({
    section: 'model',
    revision: 'c',
    value: { provider: 'Fleet gateway', model: 'claude-sonnet-5-5' },
  });
  pass?.(
    Response.json({
      ...sampleSettings,
      model: { provider: 'Fleet gateway', model: 'claude-sonnet-5-5', checkedAt },
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(
      `Saved at ${clock(checkedAt)}. odin will use claude-sonnet-5-5.`,
    ),
  );
  expect((await row(/^Model/)).textContent).toContain('claude-sonnet-5-5 on Fleet gateway');
});

test('a model the provider stopped listing stays visible as unavailable', async () => {
  serve({ settings: sampleSettings, models: { 'Fleet gateway': ['claude-sonnet-5-5'] } });
  await open('/chat?settings=model');
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Fleet gateway no longer lists claude-opus-5-5. Choose another. odin still uses claude-opus-5-5.',
  );
  expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toContain('claude-opus-5-5');
});

test('a provider that cannot list models keeps the saved choice and the draft', async () => {
  serve({
    settings: sampleSettings,
    models: {
      'Fleet gateway': ['claude-opus-5-5'],
      Default: { error: 'ODIN_MODEL_API_KEY is not set.' },
    },
  });
  const user = await open('/chat?settings=model');
  await user.click(await screen.findByRole('combobox', { name: 'Provider' }));
  await user.click(await screen.findByRole('option', { name: 'Default' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'ODIN_MODEL_API_KEY is not set.',
  );
  expect(screen.getByRole('alert').textContent).toContain('odin keeps using claude-opus-5-5.');
  expect((await row(/^Model/)).textContent).toContain('Edited, not saved');
});

test('a phrase over 30 characters blocks Save, and empty lists warn', async () => {
  serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=phrases');
  await screen.findByRole('heading', { level: 1, name: 'Status phrases' });
  expect(screen.getAllByText('None, so it uses the built-in phrase')).toHaveLength(2);
  expect(screen.getAllByText('None, so it uses the general waiting phrases')).toHaveLength(3);

  await user.click(screen.getByRole('button', { name: 'Edit Thinking phrases' }));
  await user.click(screen.getByRole('button', { name: 'Add a Thinking phrase' }));
  const field = screen.getByRole('textbox', { name: 'Thinking phrase 2' });
  await user.type(field, 'x'.repeat(32));
  expect(screen.getByText('32 characters. Shorten it to 30 or fewer.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
  expect(screen.getByText('Shorten the long phrase to save.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Discard' }).disabled).toBe(false);
  expect(within(screen.getByTestId('phrase-preview')).getByText('x'.repeat(32))).toBeTruthy();
});

test('a chosen image previews until saved and submits as a data URL', async () => {
  const posts = serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=identity');
  await screen.findByRole('button', { name: 'Change image' });
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) {
    throw new Error('No file input');
  }
  await user.upload(input, new File(['big'.repeat(400_000)], 'big.png', { type: 'image/png' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Use a PNG, JPEG or WebP image up to 1 MiB.',
  );
  await user.upload(input, new File(['png'], 'face.png', { type: 'image/png' }));
  await screen.findByText('Preview until you save.');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]?.value).toEqual({
    name: 'odin',
    image: 'data:image/png;base64,cG5n',
  });
});

test('on a phone the gear opens the index, and each section leads back to it', async () => {
  serve({ settings: sampleSettings, models: { 'Fleet gateway': ['claude-opus-5-5'] } });
  const user = await open('/chat', true);
  await user.click(await screen.findByRole('button', { name: 'Settings' }));
  await user.click(await row(/^Model/));
  expect(await screen.findByRole('heading', { level: 1, name: 'Model' })).toBeTruthy();
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  expect(await row(/^Identity/)).toBeTruthy();
  expect(screen.queryByRole('heading', { level: 1, name: 'Model' })).toBeNull();
});

test('the live status line picks one configured phrase per state and keeps it', async () => {
  const { endedAt: _, ...running } = { ...exchange, status: 'thinking' };
  const random = vi.spyOn(Math, 'random');
  random.mockReturnValue(0);
  serve({
    settings: {
      ...sampleSettings,
      phrases: { ...sampleSettings.phrases, thinking: ['Mulling', 'Pondering'] },
    },
    models: {},
    latest: running,
  });
  await open('/chat?thread=one');
  await screen.findByRole('heading', { level: 1, name: 'First question' });
  await waitFor(() => expect(header()).toContain('Mulling'));
  random.mockReturnValue(0.99);
  await new Promise((resolve) => {
    setTimeout(resolve, 1700);
  });
  expect(header()).toContain('Mulling');
});

test('a save that cannot reach the server keeps the draft and says so in the index', async () => {
  serve({
    settings: sampleSettings,
    models: {},
    save: () => {
      throw new TypeError('Failed to fetch');
    },
  });
  const user = await open('/chat?settings=instructions');
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Instructions' });
  await waitFor(() => expect(field.value).toBe('Answer briefly.'));
  await user.type(field, ' Use lists.');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Could not reach the Odin server',
  );
  expect((await row(/^Instructions/)).textContent).toContain('Not saved, server unreachable');
  expect(field.value).toBe('Answer briefly. Use lists.');
});

test('a refused Model save shows the server explanation once and keeps the chosen model', async () => {
  const error =
    'Fleet gateway no longer lists this model. Choose another. The saved model is still claude-opus-5-5.';
  serve({
    settings: sampleSettings,
    models: { 'Fleet gateway': ['claude-opus-5-5', 'claude-sonnet-5-5'] },
    save: () => Response.json({ error, field: 'model' }, { status: 400 }),
  });
  const user = await open('/chat?settings=model');
  await user.click(await screen.findByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'claude-sonnet-5-5' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toBe(error);
  expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toContain(
    'claude-sonnet-5-5',
  );
});

test('a delayed reply to an earlier save keeps a later save to another section visible', async () => {
  let finish: ((r: Response) => void) | undefined;
  const early = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const first = {
    ...sampleSettings,
    instructions: 'Say hello.',
    revisions: { ...sampleSettings.revisions, instructions: 'new-instructions' },
  };
  const second = {
    ...first,
    identity: { ...first.identity, name: 'Freya' },
    revisions: { ...first.revisions, identity: 'new-identity' },
  };
  serve({
    settings: sampleSettings,
    models: {},
    save: ({ section }) => (section === 'instructions' ? early : Response.json(second)),
  });
  const user = await open('/chat?settings=instructions');
  const input = await screen.findByRole('textbox', { name: 'Instructions' });
  await user.clear(input);
  await user.type(input, 'Say hello.');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await user.click(await row(/^Identity/));
  const name = await screen.findByRole('textbox', { name: 'Name' });
  await user.clear(name);
  await user.type(name, 'Freya');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await row(/^Identity.*Freya/);
  finish?.(Response.json(first));
  await row(/^Instructions.*Say hello/);
  await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).value).toBe('Freya');
});

test('an image read must merge with name typing during the read', async () => {
  const posts = serve({ settings: sampleSettings, models: {} });
  const read = FileReader.prototype.readAsDataURL;
  let finish: (() => void) | undefined;
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (
    this: FileReader,
    file: Blob,
  ) {
    finish = () => read.call(this, file);
  });
  const user = await open('/chat?settings=identity');
  const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Name' });
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const png = new File(['image'], 'face.png', { type: 'image/png' });
  await user.upload(input, png);
  expect(finish).toBeTypeOf('function');
  await user.clear(field);
  await user.type(field, 'Nova');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(posts).toHaveLength(0);
  expect(field.value).toBe('Nova');
  finish?.();
  await screen.findByText('Preview until you save.');
  const afterRead = field.value;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect({ afterRead, posted: posts[0]?.value }).toMatchObject({
    afterRead: 'Nova',
    posted: { name: 'Nova', image: expect.stringMatching(/^data:image\/png/) },
  });
});

test('the active phrase must stay fixed when settings arrive late', async () => {
  const { endedAt: _, ...running } = { ...exchange, status: 'thinking' };
  const settings = {
    ...sampleSettings,
    phrases: { ...sampleSettings.phrases, thinking: ['Mulling'] },
  };
  serve({ settings, models: {}, latest: running });
  const originalFetch = globalThis.fetch;
  let finish: ((r: Response) => void) | undefined;
  const settingsRequest = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    url === '/api/agent/settings' ? settingsRequest : originalFetch(url, init),
  );
  await open('/chat?thread=one');

  await waitFor(() => expect(header()).toContain('Thinking…'));
  await act(async () => {
    finish?.(Response.json(settings));
  });
  expect(header()).toContain('Thinking…');
});

test('discarding a stale draft must reload it even when a different section saves first', async () => {
  const remote = {
    ...sampleSettings,
    instructions: 'Answer in German.',
    revisions: { ...sampleSettings.revisions, instructions: 'b2' },
  };
  const renamed = {
    ...remote,
    identity: { ...remote.identity, name: 'Nova' },
    revisions: { ...remote.revisions, identity: 'a2' },
  };
  serve({
    settings: sampleSettings,
    models: {},
    save: ({ section }) =>
      section === 'identity'
        ? Response.json(renamed)
        : Response.json({ error: 'Another device saved Instructions first.' }, { status: 409 }),
  });
  const originalFetch = globalThis.fetch;
  let holdRead = false;
  let requested = false;
  let finish: ((r: Response) => void) | undefined;
  const reloadRequest = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url === '/api/agent/settings' && !init?.method && holdRead) {
      requested = true;
      return reloadRequest;
    }
    return originalFetch(url, init);
  });
  const user = await open('/chat?settings=instructions');
  const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Instructions' });
  await waitFor(() => expect(field.value).toBe('Answer briefly.'));
  await user.type(field, ' Use lists.');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('alert');
  holdRead = true;
  await user.click(screen.getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(requested).toBe(true));
  await user.click(await row(/^Identity/));
  const name = await screen.findByRole('textbox', { name: 'Name' });
  await user.clear(name);
  await user.type(name, 'Nova');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await row(/^Identity.*Nova/);
  finish?.(Response.json(remote));
  await user.click(await row(/^Instructions/));
  const current = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Instructions' });
  expect(current.value).toBe('Answer in German.');
  expect((await row(/^Identity/)).textContent).toContain('Nova');
});

test('a removed provider cannot be described as in use', async () => {
  serve({
    settings: { ...sampleSettings, providers: ['Default'] },
    models: { 'Fleet gateway': { error: 'Choose a provider configured on this server.' } },
  });
  await open('/chat?settings=model');
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(/cannot (start|run)|unavailable/i);
});

test('keyboard focus stays in the editor after a successful Save', async () => {
  serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=instructions');
  const field = await screen.findByRole('textbox', { name: 'Instructions' });
  await user.type(field, ' Use lists.');
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save' }));
  await user.keyboard('{Enter}');
  await screen.findByText(/^Saved at /);
  expect(document.activeElement).toBe(field);
});

test('after settings load, phone header and pinned bar share a phrase through a Run transition', async () => {
  const { endedAt: _, ...running } = { ...exchange, status: 'thinking' };
  const server: Server = {
    settings: {
      ...sampleSettings,
      phrases: { ...sampleSettings.phrases, thinking: ['Mulling'], replying: ['Writing'] },
    },
    models: {},
    latest: running,
  };
  serve(server);
  await open('/chat?thread=one', true);
  await waitFor(() => expect(header()).toContain('Mulling'));
  fireEvent.scroll(document.querySelector('.reading')!);
  expect(document.querySelector('.pinned .status')?.textContent).toBe('Mulling');
  server.latest = { ...running, status: 'replying' };
  fireEvent.focus(window);
  await waitFor(() => expect(header()).toContain('Writing'));
  expect(document.querySelector('.pinned .status')?.textContent).toBe('Writing');
});

test('revisiting a thinking Run keeps its phrase across Thread switches', async () => {
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  serve({
    settings: {
      ...sampleSettings,
      phrases: { ...sampleSettings.phrases, thinking: ['Mulling', 'Pondering'] },
    },
    models: {},
  });
  const fetchSettings = globalThis.fetch;
  const threads = ['one', 'two'].map((threadId) => ({
    threadId,
    title: 'Thread ' + threadId,
    activityAt: stamp,
    latest: {
      runId: 'run-' + threadId,
      inputId: threadId,
      text: 'Hello',
      status: 'thinking',
      startedAt: stamp,
    },
  }));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (!url.startsWith('/api/threads')) {
      return fetchSettings(url, init);
    }
    const selected = threads.find((row) => url.endsWith('threadId=' + row.threadId));
    return Promise.resolve(
      Response.json({ threads, transcript: selected ? [{ ...selected.latest, replies: [] }] : [] }),
    );
  });
  const user = await open('/chat');
  await user.click(await row(/^Thread one/));
  await waitFor(() => expect(header()).toContain('Mulling'));
  random.mockReturnValue(0.99);
  await user.click(await row(/^Thread two/));
  await waitFor(() => expect(header()).toContain('Pondering'));
  await user.click(await row(/^Thread one/));
  await waitFor(() => expect(header()).toContain('Mulling'));
});

const hex = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Highlight' });

test('Theme previews each draft separately and saves only readable highlights in this browser', async () => {
  const posts = serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=identity&thread=one');
  await user.click(await row(/^Theme/));
  const click = async (name: string) => user.click(screen.getByRole('button', { name }));
  const change = (value: string) => fireEvent.input(hex(), { target: { value } });
  expect(hex().value).toBe('#1558AD');
  await click('Ember Dark');
  change('#90E0CC');
  expect(document.documentElement.style.getPropertyValue('--highlight')).toBe('#90E0CC');
  change('#111111');
  expect(screen.getByRole('alert').textContent).toContain('contrast');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Use Ember' }).disabled).toBe(true);
  expect(document.documentElement.style.getPropertyValue('--highlight')).toBe('#90E0CC');
  await click('Fjord Light');
  expect(hex().value).toBe('#1558AD');
  await click('Ember Dark');
  expect(hex().value).toBe('#111111');
  change('#90E0CC');
  await click('Use Ember');
  expect(JSON.parse(localStorage.getItem('odin.theme') ?? 'null')).toEqual({
    theme: 'Ember',
    highlights: { Ember: '#90E0CC' },
  });
  change('nope');
  expect(screen.getByRole('alert').textContent).toContain('six hex digits');
  await click('Reset to default');
  expect(hex().value).toBe('#FFB780');
  await click('Discard');
  expect(hex().value).toBe('#90E0CC');
  await click('Reset to default');
  await click('Save');
  expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull();
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  expect((await row(/^Theme/)).textContent).toContain('Ember');
  expect(posts).toHaveLength(0);
});

test('a change from another tab keeps the current preview intact until the owner leaves Theme', async () => {
  localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Linden' }));
  serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=theme');
  await user.click(await screen.findByRole('button', { name: 'Iris Dark' }));
  fireEvent.input(hex(), { target: { value: '#90E0CC' } });
  localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Fjord' }));
  fireEvent(window, new StorageEvent('storage', { key: 'odin.theme' }));
  expect(document.documentElement.dataset.theme).toBe('Iris');
  expect(document.documentElement.style.getPropertyValue('--highlight')).toBe('#90E0CC');
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  await row(/^Theme.*Fjord/);
  expect(document.documentElement.dataset.theme).toBe('Fjord');
});

test('keyboard focus returns to Highlight when a theme action disappears', async () => {
  localStorage.setItem(
    'odin.theme',
    JSON.stringify({ theme: 'Fjord', highlights: { Fjord: '#0D47A1' } }),
  );
  serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=theme&thread=one');
  async function activate(name: string) {
    (await screen.findByRole('button', { name })).focus();
    await user.keyboard('{Enter}');
    expect.soft(document.activeElement === hex(), name).toBe(true);
  }
  await activate('Reset to default');
  await activate('Save');
  await user.click(screen.getByRole('button', { name: 'Iris Dark' }));
  await activate('Use Iris');
  await user.click(screen.getByRole('button', { name: 'Fjord Light' }));
  await activate('Discard');
});

test('saving a highlight keeps another theme’s update even before its storage event arrives', async () => {
  localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Fjord' }));
  serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=theme');
  fireEvent.input(hex(), { target: { value: '#002244' } });
  localStorage.setItem(
    'odin.theme',
    JSON.stringify({ theme: 'Iris', highlights: { Iris: '#90E0CC' } }),
  );
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(JSON.parse(localStorage.getItem('odin.theme') ?? 'null')).toEqual({
    theme: 'Fjord',
    highlights: { Iris: '#90E0CC', Fjord: '#002244' },
  });
});

test('a failed write keeps other temporary highlights while the browser still returns old settings', async () => {
  localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Fjord' }));
  serve({ settings: sampleSettings, models: {} });
  const user = await open('/chat?settings=theme');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Quota exceeded');
  });
  fireEvent.input(hex(), { target: { value: '#002244' } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await user.click(screen.getByRole('button', { name: 'Iris Dark' }));
  await user.click(screen.getByRole('button', { name: 'Use Iris' }));
  await user.click(screen.getByRole('button', { name: 'Fjord Light' }));
  expect(hex().value).toBe('#002244');
});
