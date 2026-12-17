import { filingTools, historyTools, readAttachmentTool, scheduleHistoryTool } from '@odin/core';
import type {
  FilingStore,
  HistoryStore,
  OdinTool,
  ScheduleHistoryStore,
  ThreadStore,
} from '@odin/core';

/**
 * Odin's own tools, the ones the server defines, for the Run `runId` in the
 * Thread `threadId` of the Agent `agentName`: they read and file that Agent's
 * Threads and nothing else, and the private execution history of its
 * Schedules, which the owner's chat may read on demand (ADR-0012).
 */
export function odinTools({
  store,
  agentName,
  threadId,
  runId,
}: {
  readonly store: HistoryStore &
    FilingStore &
    ScheduleHistoryStore &
    Pick<typeof ThreadStore.Service, 'threadAttachments'>;
  readonly agentName: string;
  readonly threadId: string;
  readonly runId: string;
}): ReadonlyArray<OdinTool> {
  return [
    ...historyTools({ store, agentName }),
    ...filingTools({ store, agentName, threadId, runId }),
    readAttachmentTool({ store, threadId }),
    scheduleHistoryTool(store, { kind: 'owner', agentName }),
  ];
}
