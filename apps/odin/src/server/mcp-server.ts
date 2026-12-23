import {
  historyTools,
  makePairing,
  mcpHandler,
  scheduleHistoryTool,
  scheduleTools,
  servedTools,
} from '@odin/core';
import type { ConnectionPool, MemoryProvider, OdinConfig, Pairing, ThreadStore } from '@odin/core';
import { scheduleCatalog } from './schedules.ts';
import { serverVersion } from './server-version.ts';

/** Odin's MCP server, with the pairing that gives a Caller its key. */
export interface McpServer {
  /** Answers one HTTP request of an MCP client. */
  readonly answer: ReturnType<typeof mcpHandler>;
  readonly pairing: Pairing;
  /** The names of the tools Odin serves, which a Caller can be granted. */
  readonly served: ReadonlyArray<string>;
}

/**
 * Odin's MCP server (docs/configuration.md, "Odin's MCP server") over the
 * tools the file names, with a warning logged for each it leaves out, or
 * undefined when it has none to serve. No Run or Thread is behind a client's
 * call, so only tools that need neither are offered to it.
 */
export function openMcpServer({
  config,
  store,
  agentName,
  memory,
  connections,
}: {
  readonly config: OdinConfig;
  readonly store: typeof ThreadStore.Service;
  readonly agentName: string;
  readonly memory: MemoryProvider<never>;
  readonly connections: ConnectionPool;
}): McpServer | undefined {
  const { tools, warnings } = servedTools(config, [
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
  for (const warning of warnings) {
    console.error(warning);
  }
  if (tools.length === 0) {
    return undefined;
  }
  const served = tools.map(({ name }) => name);
  return {
    answer: mcpHandler({ tools, store, version: serverVersion }),
    pairing: makePairing({ store, served }),
    served,
  };
}
