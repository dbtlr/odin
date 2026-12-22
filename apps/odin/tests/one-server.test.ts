import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

// One server process per Thread store (docs/architecture.md, "Who runs the
// work"). Two whole Odin servers run in processes of their own against one
// store, with a model stand-in that never finishes a reply.

const serverScript = fileURLToPath(new URL('fixtures/odin-server.ts', import.meta.url));

interface OdinServer {
  readonly url: string;
  readonly process: ChildProcess;
  readonly log: () => string;
}

let directory: string;
let model: Server;
let modelRequests = 0;
const servers: Array<ChildProcess> = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-one-server-'));
  modelRequests = 0;
  model = createHttpServer((request, response) => {
    modelRequests += 1;
    request.resume();
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = {
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'test-model',
      choices: [{ index: 0, delta: { content: 'An unfinished' }, finish_reason: null }],
    };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => stop(server, 'SIGKILL')));
  model.closeAllConnections();
  model.close();
  await rm(directory, { recursive: true });
});

/** Writes a config that names `storeFile`, and returns its path. */
async function configFor(storeFile: string): Promise<string> {
  const address = model.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The model stand-in is not listening on a TCP port');
  }
  const file = join(directory, `${storeFile}.config.json`);
  await writeFile(
    file,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model: {
          provider: 'openai-compatible',
          baseURL: `http://127.0.0.1:${address.port}/v1`,
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
      },
      store: { file: join(directory, storeFile) },
    }),
  );
  return file;
}

async function startServer(config: string): Promise<OdinServer> {
  const child = spawn(process.execPath, [serverScript], {
    env: { ...process.env, ODIN_CONFIG: config, ODIN_TEST_MODEL_KEY: 'test-key' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(child);
  let log = '';
  child.stderr.on('data', (data: Buffer) => {
    log += data.toString();
  });
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout.on('data', (data: Buffer) => resolve(data.toString().trim()));
    child.on('exit', () => reject(new Error(`The server exited before listening: ${log}`)));
  });
  return { url, process: child, log: () => log };
}

async function stop(server: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  if (server.exitCode !== null || server.signalCode !== null) {
    return;
  }
  const exited = once(server, 'exit');
  server.kill(signal);
  await exited;
}

const threadsOf = (server: OdinServer) => fetch(new URL('/api/threads', server.url));

/** Starts Run r1 on Thread t1 and returns once the model is answering it. */
async function startLiveRun(server: OdinServer): Promise<void> {
  const response = await fetch(new URL('/api/chat', server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      threadId: 't1',
      runId: 'r1',
      messages: [{ id: 'm1', role: 'user', content: 'Take your time.' }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  expect(response.status).toBe(200);
  await vi.waitFor(() => expect(modelRequests).toBe(1), 10_000);
}

/** The whole event log, read as an inspecting process reads it. */
function events(storeFile: string) {
  const db = new DatabaseSync(join(directory, storeFile), { readOnly: true });
  try {
    return db.prepare('SELECT stream_id, sequence, type, payload FROM events ORDER BY rowid').all();
  } finally {
    db.close();
  }
}

test.each(['SIGTERM', 'SIGKILL'] as const)(
  'a second server leaves a live Run alone, and recovers it once %s stops the first',
  async (signal) => {
    const config = await configFor('odin.db');
    const first = await startServer(config);
    await startLiveRun(first);
    const before = events('odin.db');

    const second = await startServer(config);
    const refused = await threadsOf(second);

    expect(refused.status).toBe(500);
    expect(await refused.json()).toEqual({
      error: `Another Odin server is using the Thread store at ${join(directory, 'odin.db')}. Stop that server and try again, or set a different store.file in this server's Odin config and restart it.`,
    });
    expect(second.log()).toContain('Another Odin server is using the Thread store');
    expect(events('odin.db')).toEqual(before);
    expect(modelRequests).toBe(1);
    expect((await threadsOf(first)).status).toBe(200);

    await stop(first.process, signal);

    expect((await threadsOf(second)).status).toBe(200);
    await vi.waitFor(() => expect(modelRequests).toBe(2), 10_000);
    expect(events('odin.db').map(({ type }) => type)).toContain('RunContinued');
  },
  60_000,
);

test('two servers run beside each other on stores of their own', async () => {
  const [one, two] = await Promise.all([
    startServer(await configFor('one.db')),
    startServer(await configFor('two.db')),
  ]);

  expect((await threadsOf(one)).status).toBe(200);
  expect((await threadsOf(two)).status).toBe(200);
}, 60_000);
