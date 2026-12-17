// Test MCP servers for the Connections tests: a Streamable HTTP server whose
// tools the test supplies, and the path of a stdio server script (see
// mcp-stdio-server.ts). Built on the MCP server SDK so they speak the real protocol.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { Server } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { McpServer, createMcpHandler, fromJsonSchema } from '@modelcontextprotocol/server';
import type {
  CallToolResult,
  JSONObject,
  JsonSchemaType,
  ToolAnnotations,
} from '@modelcontextprotocol/server';

/** Absolute path of the stdio server script; run it with `node`. */
export const stdioServerPath = fileURLToPath(new URL('./mcp-stdio-server.ts', import.meta.url));

export interface HttpMcpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaType;
  readonly annotations?: ToolAnnotations;
  /** The version the tool lists in its `_meta`, which it says it enforces. */
  readonly version?: string;
  /**
   * Runs when the Agent calls the tool; `signal` aborts when the client
   * cancels, and `expectedVersion` is the version the request's `_meta` names.
   */
  readonly handler: (
    args: JSONObject,
    signal: AbortSignal,
    expectedVersion: unknown,
  ) => CallToolResult | Promise<CallToolResult>;
}

export interface HttpMcpServerOptions {
  readonly tools: ReadonlyArray<HttpMcpTool>;
}

export interface HttpMcpServer {
  readonly url: string;
  /** The headers of every HTTP request the server received, in arrival order. */
  readonly requests: Array<IncomingHttpHeaders>;
  readonly close: () => Promise<void>;
}

function buildServer({ tools }: HttpMcpServerOptions): McpServer {
  const server = new McpServer({ name: 'test-http-server', version: '1.0.0' });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: fromJsonSchema<JSONObject>(tool.inputSchema),
        annotations: tool.annotations,
        ...(tool.version !== undefined && { _meta: { 'odin/version': tool.version } }),
      },
      (args, ctx) =>
        tool.handler(args, ctx.mcpReq.signal, ctx.mcpReq._meta?.['odin/expected-version']),
    );
  }
  return server;
}

async function toWebRequest(req: IncomingMessage, origin: string): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) {
      headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
  }
  const init: RequestInit = { method: req.method ?? 'GET', headers };
  if (init.method !== 'GET' && init.method !== 'HEAD') {
    init.body = await buffer(req);
  }
  return new Request(new URL(req.url ?? '/', origin), init);
}

/** The TCP port a listening server is bound to. */
export function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The server is not listening on a TCP port.');
  }
  return address.port;
}

/** Serves `options.tools` over Streamable HTTP on 127.0.0.1 at an OS-chosen port. */
export async function startHttpMcpServer(options: HttpMcpServerOptions): Promise<HttpMcpServer> {
  const requests: HttpMcpServer['requests'] = [];
  const handler = createMcpHandler(() => buildServer(options));
  const httpServer = createServer((req, res) => {
    requests.push({ ...req.headers });
    const origin = `http://${req.headers.host ?? '127.0.0.1'}`;
    const aborter = new AbortController();
    res.on('close', () => aborter.abort());
    toWebRequest(req, origin)
      .then((request) => handler.fetch(request))
      .then(async (response) => {
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body === null) {
          res.end();
          return;
        }
        for await (const chunk of response.body) {
          if (!res.write(chunk)) {
            await once(res, 'drain');
          }
        }
        res.end();
      })
      .catch(() => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end();
      });
  });
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  return {
    url: `http://127.0.0.1:${portOf(httpServer)}/mcp`,
    requests,
    close: async () => {
      await handler.close();
      httpServer.closeAllConnections();
      httpServer.close();
      await once(httpServer, 'close');
    },
  };
}
