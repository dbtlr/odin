import { filingTools, historyTools, readAttachmentTool } from '@odin/core';
import type { FilingStore, HistoryStore, OdinTool, ThreadStore } from '@odin/core';

/**
 * Odin's own tools, the ones the server defines, for the Run `runId` in the
 * Thread `threadId` of the Agent `agentName`: they read and file that Agent's
 * Threads and nothing else.
 */
export function odinTools({
  store,
  agentName,
  threadId,
  runId,
}: {
  readonly store: HistoryStore &
    FilingStore &
    Pick<typeof ThreadStore.Service, 'threadAttachments'>;
  readonly agentName: string;
  readonly threadId: string;
  readonly runId: string;
}): ReadonlyArray<OdinTool> {
  return [
    ...historyTools({ store, agentName }),
    ...filingTools({ store, agentName, threadId, runId }),
    readAttachmentTool({ store, threadId }),
  ];
}
