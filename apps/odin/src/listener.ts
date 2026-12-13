import { fileURLToPath } from 'node:url';
import { staticMiddleware } from 'srvx/static';
import { serve } from 'srvx/node';

type Handler = (request: Request) => Response | Promise<Response>;

function listenerSettings(env: NodeJS.ProcessEnv) {
  const hostname = env['ODIN_BIND'] ?? '127.0.0.1';
  if (hostname !== '127.0.0.1' && hostname !== '::1') {
    throw new Error('Set ODIN_BIND to 127.0.0.1 or ::1.');
  }
  const rawPort = env['ODIN_PORT'] ?? '3000';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65_535) {
    throw new Error('Set ODIN_PORT to a decimal port from 1 to 65535.');
  }
  const configured = env['ODIN_ORIGIN'];
  const local = `http://${hostname === '::1' ? '[::1]' : hostname}:${port}`;
  const origin = URL.parse(configured ?? local);
  if (!origin || (configured !== undefined && !/^https:\/\/[^\s/?#@\\]+\/?$/i.test(configured))) {
    throw new Error(
      'Set ODIN_ORIGIN to the HTTPS origin of the tailnet proxy or unset it for local use.',
    );
  }
  return { hostname, port, origin };
}

// Importing the built handler starts recovery. Only the process that bound the port may do that.
export async function listen(env: NodeJS.ProcessEnv, load: () => Promise<Handler>) {
  const { hostname, port, origin } = listenerSettings(env);
  const server = serve({
    // Closing only the socket would let a restart recover a Run this process still owns.
    gracefulShutdown: false,
    hostname,
    port,
    middleware: [
      (request, next) => {
        const source = request.headers.get('origin');
        if (
          request.headers.get('host')?.toLowerCase() !== origin.host ||
          (source !== null && source !== origin.origin)
        ) {
          return new Response('Unexpected host or origin.', { status: 403 });
        }
        return next();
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
