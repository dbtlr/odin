import { historyTools } from '@odin/core';
import type { HistoryStore, OdinTool } from '@odin/core';

/**
 * Odin's own tools, the ones the server defines, for the Agent `agentName`:
 * they read that Agent's Threads and nothing else.
 */
export function odinTools({
  store,
  agentName,
}: {
  readonly store: HistoryStore;
  readonly agentName: string;
}): ReadonlyArray<OdinTool> {
  return historyTools({ store, agentName });
}
