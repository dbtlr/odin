import {
  filingTools,
  historyTools,
  readAttachmentTool,
  scheduleHistoryTool,
  scheduleTools,
} from '@odin/core';
import type {
  FilingStore,
  HistoryStore,
  OdinTool,
  ScheduleCatalog,
  ScheduleHistoryStore,
  ThreadStore,
} from '@odin/core';
import type { Effect } from 'effect';

/**
 * Odin's own tools, the ones the server defines, for the Run `runId` in the
 * Thread `threadId` of the Agent `agentName`: they read and file that Agent's
 * Threads and nothing else, read the private execution history of its
 * Schedules, and manage its Schedules, which the owner's chat may do on
 * demand (ADR-0012). `catalog` is the Connection tools a Schedule may be
 * granted or approved to call. A scheduled execution never gets these.
 */
export function odinTools({
  store,
  agentName,
  displayName,
  threadId,
  runId,
  catalog,
}: {
  readonly store: HistoryStore & FilingStore & ScheduleHistoryStore & typeof ThreadStore.Service;
  readonly agentName: string;
  /** The Agent's name as the owner sees it, for the Schedule tools' Approvals. */
  readonly displayName: string;
  readonly threadId: string;
  readonly runId: string;
  readonly catalog: Effect.Effect<ScheduleCatalog>;
}): ReadonlyArray<OdinTool> {
  return [
    ...historyTools({ store, agentName }),
    ...filingTools({ store, agentName, threadId, runId }),
    readAttachmentTool({ store, threadId }),
    scheduleHistoryTool(store, { kind: 'owner', agentName }),
    ...scheduleTools({ store, agentName, displayName, threadId, catalog }),
  ];
}
