import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterEach, expect, test } from 'vite-plus/test';

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle r="24"/></svg>';

let app: ViteDevServer | undefined;
let directory: string | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  if (directory !== undefined) {
    await rm(directory, { recursive: true });
    directory = undefined;
  }
  delete process.env['ODIN_CONFIG'];
});

/**
 * Starts the Odin app with an Agent named Mira. `identity` gets the directory
 * that holds the config file, with an `avatar.svg` already written in it, and
 * returns the identity fields to configure.
 */
async function startWithAgent(
  identity: (directory: string) => { readonly avatar?: string; readonly color?: string },
): Promise<void> {
  const configDirectory = await mkdtemp(join(tmpdir(), 'odin-identity-page-'));
  directory = configDirectory;
  await writeFile(join(configDirectory, 'avatar.svg'), svg);
  const configFile = join(configDirectory, 'odin.config.json');
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Mira',
        instructions: 'You are Mira.',
        model: {
          provider: 'openai-compatible',
          baseURL: 'http://127.0.0.1:9/v1',
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
        ...identity(configDirectory),
      },
      store: { file: join(configDirectory, 'odin.db') },
    }),
  );
  process.env['ODIN_CONFIG'] = configFile;
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
}

function get(path: string): Promise<Response> {
  const url = app?.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error('The Odin app has no local URL');
  }
  return fetch(new URL(path, url));
}

async function chatPage(): Promise<string> {
  const response = await get('/chat?thread=identity-thread');
  expect(response.status).toBe(200);
  return response.text();
}

test('the chat page shows the configured name, avatar file, and color', async () => {
  await startWithAgent((configDirectory) => ({
    avatar: join(configDirectory, 'avatar.svg'),
    color: '#0B6E4F',
  }));

  const html = await chatPage();

  // The page title names the app, the Odin server; the page's body names only the Agent.
  const main = /<main[\s\S]*<\/main>/.exec(html)?.[0] ?? '';
  expect(main).toContain('Mira');
  expect(main).not.toContain('Odin');
  expect(html).toMatch(/--color-agent:\s*#0B6E4F/);
  expect(html).toContain('src="/api/agent/avatar"');

  const avatar = await get('/api/agent/avatar');
  expect(avatar.status).toBe(200);
  expect(avatar.headers.get('content-type')).toBe('image/svg+xml');
  expect(await avatar.text()).toBe(svg);
});

test('an avatar URL goes to the page as it is, with the default color', async () => {
  await startWithAgent(() => ({ avatar: 'https://images.example/mira.png' }));

  const html = await chatPage();

  expect(html).toContain('src="https://images.example/mira.png"');
  expect(html).toMatch(/--color-agent:\s*#3B32C4/);
  expect((await get('/api/agent/avatar')).status).toBe(404);
});

test('with no avatar and a bad color, the page shows the initial on the default color', async () => {
  await startWithAgent(() => ({ color: 'teal' }));

  const html = await chatPage();

  expect(html).toMatch(/data-agent-initial[^>]*>M</);
  expect(html).not.toContain('<img');
  expect(html).toMatch(/--color-agent:\s*#3B32C4/);
  expect((await get('/api/agent/avatar')).status).toBe(404);
});

test('a missing seed image returns when the file is restored after setup', async () => {
  await startWithAgent((dir) => ({ avatar: join(dir, 'later.svg') }));
  expect(await chatPage()).toContain('data-agent-initial');
  expect((await get('/api/agent/avatar')).status).toBe(404);
  if (!directory) {
    throw new Error('No test directory');
  }
  await writeFile(join(directory, 'later.svg'), svg);
  await app?.close();
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
  expect(await chatPage()).toContain('src="/api/agent/avatar"');
  expect(await (await get('/api/agent/avatar')).text()).toBe(svg);
});
