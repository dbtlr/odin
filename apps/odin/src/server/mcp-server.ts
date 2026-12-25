import {
  historyTools,
  makePairing,
  mcpHandler,
  scheduleHistoryTool,
  scheduleTools,
  sendRequestName,
  servedTools,
} from '@odin/core';
import type {
  ConnectionPool,
  MemoryProvider,
  OdinConfig,
  Pairing,
  RequestDesk,
  ThreadStore,
} from '@odin/core';
import { scheduleCatalog } from './schedules.ts';
import { serverVersion } from './server-version.ts';

/** Odin's MCP server, with the pairing that gives a Caller its key. */
export interface McpServer {
  /** Answers one HTTP request of an MCP client. */
  readonly answer: ReturnType<typeof mcpHandler>;
  readonly pairing: Pairing;
  /** The names of the tools Odin serves, which a Caller can be granted, `send_request` among them. */
  readonly served: ReadonlyArray<string>;
}

/**
 * Odin's MCP server (docs/configuration.md, "Odin's MCP server") over the
 * tools it can serve. No Run or Thread is behind a client's call, so only
 * tools that need neither are served.
 */
export function openMcpServer({
  config,
  store,
  agentName,
  memory,
  connections,
  requests,
}: {
  readonly config: OdinConfig;
  readonly store: typeof ThreadStore.Service;
  readonly agentName: string;
  readonly memory: MemoryProvider<never>;
  readonly connections: ConnectionPool;
  /** Records and starts the Requests of Callers. */
  readonly requests: RequestDesk;
}): McpServer {
  if (config.mcp !== undefined) {
    console.error(
      'The mcp section of the configuration no longer has any effect, so remove it. You decide in Settings what each Caller may use (docs/configuration.md, “Odin’s MCP server”).',
    );
  }
  const tools = servedTools([
    ...historyTools({ store, agentName }),
    scheduleHistoryTool(store, { kind: 'owner', agentName }),
    // Of these only list_schedules can be served, and it uses neither the
    // display name nor the Thread, which the others write into Approvals.
    ...scheduleTools({
      store,
      agentName,
      displayName: agentName,
      threadId: '',
      catalog: scheduleCatalog(connections),
    }),
    ...memory.tools,
  ]);
  const served = [sendRequestName, ...tools.map(({ name }) => name)];
  return {
    answer: mcpHandler({ tools, requests, store, version: serverVersion }),
    pairing: makePairing({ store, served }),
    served,
  };
}
