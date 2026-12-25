import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import packageJson from '../package.json' with { type: 'json' };

// Starts an image on an empty store, with the hardening flags of
// docs/deployment.md, a named volume, and the example configuration mounted
// beside it. Fails when a check below does.
//
//   node apps/odin/release/check-image.ts <image>

const [image] = process.argv.slice(2);
if (image === undefined) {
  throw new Error('Name the image to check.');
}
const { version } = packageJson;
const name = `odin-check-${randomUUID().slice(0, 8)}`;
const host = 'odin.example.ts.net';
const password = randomUUID();
const config = fileURLToPath(new URL('../odin.config.example.json', import.meta.url));

const docker = (...args: ReadonlyArray<string>) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim();

function must(holds: boolean, what: string) {
  if (!holds) {
    throw new Error(`The image is not fit to publish: ${what}`);
  }
  console.error(`ok: ${what}`);
}

/** Starts a container over the volume `name`, and answers its published port. */
function start(): number {
  docker(
    'run',
    '--detach',
    '--name',
    name,
    '--publish',
    '127.0.0.1::3000',
    '--volume',
    `${name}:/data`,
    '--volume',
    `${config}:/odin.config.json:ro`,
    '--env',
    'ODIN_CONFIG=/odin.config.json',
    '--env',
    `ODIN_ORIGIN=https://${host}`,
    '--env',
    `ODIN_OWNER_PASSWORD=${password}`,
    '--env',
    'ODIN_MODEL_API_KEY=none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    image ?? '',
  );
  return Number(docker('port', name, '3000/tcp').split(':').at(-1));
}

interface Answer {
  readonly status: number;
  readonly body: string;
  readonly cookie: string;
}

/** Sends a request as the proxy does. `fetch` cannot set the Host header. */
function send(port: number, path: string, { cookie = '', body = '' } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: body === '' ? 'GET' : 'POST',
        headers: { host, cookie, 'content-type': 'application/json' },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('end', () => {
          const [set = ''] = response.headers['set-cookie'] ?? [];
          const [pair = ''] = set.split(';');
          resolve({ status: response.statusCode ?? 0, body: text, cookie: pair });
        });
      },
    );
    outgoing.on('error', reject).end(body);
  });
}

/** Waits until Docker's own health check passes, and answers what `/health` says. */
async function healthy(port: number): Promise<string> {
  for (let tries = 0; tries < 120; tries += 1) {
    const state = docker('inspect', name, '--format', '{{.State.Status}} {{.State.Health.Status}}');
    if (state === 'running healthy') {
      return (await send(port, '/health')).body;
    }
    if (!state.startsWith('running')) {
      break;
    }
    await pause(500);
  }
  throw new Error('The image is not fit to publish: it did not become healthy.');
}

async function check() {
  must(
    docker('image', 'inspect', image ?? '', '--format', '{{.Os}}/{{.Architecture}}') ===
      'linux/amd64',
    'it is for linux/amd64',
  );
  let port = start();
  must(
    (await healthy(port)) === JSON.stringify({ status: 'ok', version }),
    `it starts on an empty store and reports ${version}`,
  );
  must(docker('exec', name, 'id', '-u') !== '0', 'it runs as an unprivileged user');
  const packages = docker('exec', name, 'ls', '/app/node_modules/.pnpm').split('\n');
  must(
    !packages.some((each) => /^(?:typescript|vite|@voidzero-dev\+vite|@babel\+core)/.test(each)),
    'it has no build tools',
  );

  const { status, cookie } = await send(port, '/api/login', { body: JSON.stringify({ password }) });
  must(status === 204, 'the owner can log in');
  must((await send(port, '/chat', { cookie })).status === 200, 'the chat page renders');
  const topic = JSON.stringify({ action: 'create', name: 'Kept' });
  must((await send(port, '/api/threads', { cookie, body: topic })).status < 300, 'it records');

  const before = Date.now();
  docker('stop', name);
  const seconds = (Date.now() - before) / 1000;
  const code = docker('inspect', name, '--format', '{{.State.ExitCode}}');
  must(code === '143' && seconds < 8, `it stops cleanly (exit ${code})`);

  docker('rm', name);
  port = start();
  await healthy(port);
  must(
    (await send(port, '/api/threads', { cookie })).body.includes('"Kept"'),
    'a new container on the same directory has what the last one recorded',
  );
}

try {
  await check();
} catch (error) {
  try {
    console.error(docker('logs', name));
  } catch {
    // There is no container to show the log of.
  }
  throw error;
} finally {
  docker('rm', '--force', '--volumes', name);
  docker('volume', 'rm', '--force', name);
}
