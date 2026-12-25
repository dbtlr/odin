import { fileURLToPath } from 'node:url';
import { staticMiddleware } from 'srvx/static';
import { serve } from 'srvx/node';
import type { ServerRequest } from 'srvx';
import { ownerPassword } from './owner-password.ts';

type Handler = (request: Request) => Response | Promise<Response>;

function listenerSettings(env: NodeJS.ProcessEnv) {
  const hostname = env['ODIN_BIND'] ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', '0.0.0.0'].includes(hostname)) {
    throw new Error('Set ODIN_BIND to 127.0.0.1 or ::1, or to 0.0.0.0 in a container.');
  }
  const rawPort = env['ODIN_PORT'] ?? '3000';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65_535) {
    throw new Error('Set ODIN_PORT to a decimal port from 1 to 65535.');
  }
  const configured = env['ODIN_ORIGIN'];
  if (configured === undefined && hostname === '0.0.0.0') {
    throw new Error('Set ODIN_ORIGIN to the HTTPS origin of the proxy when ODIN_BIND is 0.0.0.0.');
  }
  const local = `http://${hostname === '::1' ? '[::1]' : hostname}:${port}`;
  const origin = URL.parse(configured ?? local);
  if (!origin || (configured !== undefined && !/^https:\/\/[^\s/?#@\\]+\/?$/i.test(configured))) {
    throw new Error(
      'Set ODIN_ORIGIN to the HTTPS origin of the tailnet proxy or unset it for local use.',
    );
  }
  ownerPassword(env);
  return { hostname, port, origin };
}

const loopbackHost = /^(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?$/i;

/**
 * Whether this is a health check that names the listener by a loopback address
 * (docs/configuration.md, "Health"). It goes by the address as it was sent,
 * because a parsed one can read differently here and in the router.
 */
function isLoopbackHealthCheck(request: ServerRequest, host: string) {
  return (
    (request.method === 'GET' || request.method === 'HEAD') &&
    request.runtime?.node?.req.url === '/health' &&
    loopbackHost.test(host)
  );
}

// Process 1 of a container gets no default action for these signals. Any other
// process keeps it, because it ends at once where an exit can wait for a name lookup.
function endOnSignals() {
  if (process.pid !== 1) {
    return;
  }
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
}

// Importing the built handler starts recovery. Only the process that bound the port may do that.
export async function listen(env: NodeJS.ProcessEnv, load: () => Promise<Handler>) {
  const { hostname, port, origin } = listenerSettings(env);
  endOnSignals();
  const server = serve({
    // Closing only the socket would let a restart recover a Run this process still owns.
    gracefulShutdown: false,
    hostname,
    port,
    middleware: [
      async (request, next) => {
        const source = request.headers.get('origin');
        const host = request.headers.get('host')?.toLowerCase() ?? '';
        const unexpected =
          (host !== origin.host && !isLoopbackHealthCheck(request, host)) ||
          (source !== null && source !== origin.origin);
        const response = unexpected
          ? new Response('Unexpected host or origin.', { status: 403 })
          : await next();
        // The guard sets it as well, but it sees neither this refusal nor a static file.
        response.headers.set('cross-origin-resource-policy', 'same-origin');
        return response;
      },
      staticMiddleware({ dir: fileURLToPath(new URL('../dist/client/', import.meta.url)) }),
    ],
    fetch: async (request): Promise<Response> => {
      const url = new URL(request.url);
      const target = origin.origin + url.pathname + url.search;
      return (await handler)(new Request(target, request));
    },
  });
  const handler: Promise<Handler> = server.ready().then(load);
  try {
    await handler;
    return server;
  } catch (error) {
    await server.close(true);
    throw error;
  }
}
