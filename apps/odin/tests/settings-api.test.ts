import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  fetchModels,
  fetchSettings,
  pageIdentityOf,
  saveSection,
} from '../src/components/settings/api.ts';
import { sampleSettings } from './settings-fixture.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

test('the settings response decodes, and its identity is what the chat page shows, by revision', async () => {
  vi.stubGlobal('fetch', async () => Response.json(sampleSettings));
  const settings = await fetchSettings();
  expect(settings.model.checkedAt).toBe('2026-12-13T11:40:00.000Z');
  expect(pageIdentityOf(settings)).toEqual({
    name: 'odin',
    initial: 'O',
    color: '#3B32C4',
    avatarUrl: '/api/agent/avatar?revision=a',
  });
});

test('a response missing a phrase list is refused, not half-shown', async () => {
  const { waiting: _, ...phrases } = sampleSettings.phrases;
  vi.stubGlobal('fetch', async () => Response.json({ ...sampleSettings, phrases }));
  await expect(fetchSettings()).rejects.toThrow();
});

test('a save sends the section, its expected revision and the value', async () => {
  const post = vi.fn();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    post(url, init.method, JSON.parse(String(init.body)));
    return Response.json(sampleSettings);
  });
  const outcome = await saveSection('instructions', 'b', 'Answer in German.');
  expect(post).toHaveBeenCalledWith('/api/agent/settings', 'POST', {
    section: 'instructions',
    revision: 'b',
    value: 'Answer in German.',
  });
  expect(outcome).toEqual({ kind: 'saved', settings: sampleSettings });
});

test('a stale revision, a refusal with its field, and an unreachable server are told apart', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: 'Another device saved this section.' }, { status: 409 }),
  );
  expect(await saveSection('model', 'c', { provider: 'Default', model: 'x' })).toEqual({
    kind: 'stale',
    error: 'Another device saved this section.',
  });
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: 'Fleet gateway does not list x.', field: 'model' }, { status: 422 }),
  );
  expect(await saveSection('model', 'c', { provider: 'Default', model: 'x' })).toEqual({
    kind: 'refused',
    error: 'Fleet gateway does not list x.',
    field: 'model',
  });
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('Failed to fetch');
  });
  expect(await saveSection('instructions', 'b', 'Hi')).toMatchObject({ kind: 'unreachable' });
});

test('a provider that cannot list models explains why', async () => {
  const calls = vi.fn();
  vi.stubGlobal('fetch', async (url: string) => {
    calls(url);
    return url.includes('Default')
      ? Response.json({ models: ['claude-sonnet-5-5'] })
      : Response.json({ error: 'GATEWAY_MODEL_KEY is not set.' }, { status: 502 });
  });
  expect(await fetchModels('Default')).toEqual(['claude-sonnet-5-5']);
  await expect(fetchModels('Fleet gateway')).rejects.toThrow('GATEWAY_MODEL_KEY is not set.');
  expect(calls).toHaveBeenCalledWith('/api/agent/models?provider=Fleet%20gateway');
});

test('an uploaded avatar keeps its one revision when the server already included it', () => {
  const avatarUrl = '/api/agent/avatar?revision=a';
  expect(
    pageIdentityOf({ ...sampleSettings, identity: { ...sampleSettings.identity, avatarUrl } })
      .avatarUrl,
  ).toBe(avatarUrl);
});
