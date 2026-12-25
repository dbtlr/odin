import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { serve } from 'srvx/node';
import { streamOf } from '../../../packages/core/tests/fixtures/chat-completions.ts';
import type { ScriptedReply } from '../../../packages/core/tests/fixtures/chat-completions.ts';
import { storageKey } from '../src/theme/palette.ts';
import type { Preference } from '../src/theme/palette.ts';

const serveScript = fileURLToPath(new URL('../src/serve.ts', import.meta.url));
const theme: Preference = { theme: 'Fjord', highlights: {} };

/** A loopback port that was free a moment ago. The built server takes no port 0. */
async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  probe.close();
  await once(probe, 'close');
  if (address === null || typeof address === 'string') {
    throw new Error('The port probe is not listening on a TCP port');
  }
  return address.port;
}

/** The server's environment: this process's, without any Odin setting of the person running the tests. */
function cleanEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('ODIN_')),
  );
}

interface ModelScript {
  /** Adds the next replies of the model, one for each Model call. */
  readonly reply: (...replies: ReadonlyArray<ScriptedReply>) => void;
}

interface Fixtures {
  /** The password of the server's login. A server has no login unless a test sets one. */
  readonly password: string | undefined;
  /** The scripted model that the server under test calls. A Model call with no reply left fails the test. */
  readonly model: ModelScript & { readonly baseURL: string };
  /** A built Odin server of the test's own, over an empty store in a temporary directory. */
  readonly server: { readonly url: string };
  /** Presses a control the way the project's owner would: a tap on a phone, a click on a desktop. */
  readonly press: (target: Locator) => Promise<void>;
}

export const test = base.extend<Fixtures>({
  password: [undefined, { option: true }],

  // Playwright reads a fixture's needs from this parameter, and this one has none.
  // oxlint-disable-next-line no-empty-pattern
  model: async ({}, provide) => {
    const script: Array<ScriptedReply> = [];
    let unscripted = 0;
    const server = serve({
      hostname: '127.0.0.1',
      port: 0,
      silent: true,
      fetch: () => {
        const next = script.shift();
        if (next === undefined) {
          unscripted += 1;
          return streamOf({ status: 400 });
        }
        return streamOf(next);
      },
    });
    await server.ready();
    await provide({
      baseURL: new URL('v1', server.url).href,
      reply: (...replies) => void script.push(...replies),
    });
    await server.close(true);
    if (unscripted > 0) {
      throw new Error(`Odin made ${unscripted} Model calls the test did not script.`);
    }
  },

  server: [
    async ({ model, password }, provide, testInfo) => {
      const directory = await mkdtemp(join(tmpdir(), 'odin-browser-'));
      const config = join(directory, 'config.json');
      await writeFile(
        config,
        JSON.stringify({
          agent: {
            name: 'Odin',
            instructions: 'You are Odin.',
            model: {
              provider: 'openai-compatible',
              baseURL: model.baseURL,
              model: 'test-model',
              apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
            },
          },
          store: { file: join(directory, 'odin.db') },
        }),
      );
      const port = await freePort();
      const url = `http://127.0.0.1:${port}`;
      const env: NodeJS.ProcessEnv = {
        ...cleanEnvironment(),
        ODIN_CONFIG: config,
        ODIN_PORT: String(port),
        ODIN_TEST_MODEL_KEY: 'test-key',
      };
      if (password !== undefined) {
        env['ODIN_OWNER_PASSWORD'] = password;
      }
      const child = spawn(process.execPath, [serveScript], {
        // Not the app's directory, where a configured server keeps its file and store.
        cwd: directory,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let log = '';
      for (const output of [child.stdout, child.stderr]) {
        output.on('data', (data: Buffer) => {
          log += data.toString();
        });
      }
      const exited = once(child, 'exit');
      const answers = async () => {
        // Gives up before the fixture's limit, so the server is still stopped and its log shown.
        const deadline = AbortSignal.timeout(50_000);
        while (child.exitCode === null && child.signalCode === null && !deadline.aborted) {
          const response = await fetch(`${url}/chat`, { signal: deadline }).catch(() => undefined);
          if (response?.ok === true) {
            return;
          }
          await new Promise((resolve) => {
            setTimeout(resolve, 100);
          });
        }
        throw new Error(`The Odin server did not start:\n${log}`);
      };
      try {
        await answers();
        await provide({ url });
      } finally {
        child.kill('SIGKILL');
        await exited;
        if (testInfo.status !== testInfo.expectedStatus) {
          await testInfo.attach('odin-server.log', { body: log, contentType: 'text/plain' });
        }
        await rm(directory, { recursive: true });
      }
    },
    // Its own limit, so a slow start on a busy machine takes no time from the test.
    { timeout: 60_000 },
  ],

  // Every address a test opens is on its server.
  baseURL: async ({ server }, provide) => {
    await provide(server.url);
  },

  // A browser that has chosen its theme opens on the chat, not on the chooser.
  page: async ({ page }, provide) => {
    await page.addInitScript(
      ([key, value]) => {
        localStorage.setItem(key, value);
      },
      [storageKey, JSON.stringify(theme)] as const,
    );
    await provide(page);
  },

  press: async ({ hasTouch }, provide) => {
    await provide((target) => (hasTouch === true ? target.tap() : target.click()));
  },
});

export { expect } from '@playwright/test';
