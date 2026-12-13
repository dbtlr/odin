import { retryStoppedReason } from './decider.ts';
import type { Filing, Topic } from './decider.ts';
import type { StoredEvent } from './events.ts';

export interface Exchange {
  readonly inputId: string;
  readonly text: string;
  readonly runId: string;
  readonly startedAt: string;
  readonly restartedAt?: string;
  readonly endedAt?: string;
  readonly status: 'thinking' | 'replying' | 'completed' | 'stopped' | 'failed' | 'cut-off';
  readonly reason?: string;
}
export interface ThreadSummary extends Filing {
  readonly threadId: string;
  readonly title: string;
  readonly activityAt: string;
  readonly latest: Exchange;
}
export interface TranscriptEntry extends Exchange {
  readonly replies: ReadonlyArray<string>;
}
export interface ChatView {
  readonly topics: ReadonlyArray<Topic>;
  readonly threads: ReadonlyArray<ThreadSummary>;
  readonly transcript: ReadonlyArray<TranscriptEntry>;
}

// Recovery starts another Run for the same Input. Replacing the value in
// insertion order keeps the owner's message in place, with just one outcome.
export function chatViewOf(
  events: ReadonlyArray<StoredEvent>,
  selected: string | undefined,
  topics: ReadonlyArray<Topic>,
  filings: ReadonlyMap<string, Filing>,
): ChatView {
  const titles = new Map<string, string>();
  const inputs = new Map<string, string>();
  const exchanges = new Map<string, Exchange>();
  const byRun = new Map<string, string>();
  const replies = new Map<string, Array<string>>();
  const rows = new Map<string, ThreadSummary>();
  const selectedInputs = new Set<string>();
  for (const { event, recordedAt } of events) {
    if (
      !('threadId' in event) ||
      event._tag === 'ThreadOpened' ||
      event._tag === 'ThreadMoved' ||
      event._tag === 'ThreadPinSet'
    ) {
      continue;
    }
    const { threadId } = event;
    if (event._tag === 'InputReceived') {
      if (!titles.has(threadId)) {
        titles.set(threadId, event.input.text);
      }
      inputs.set(event.inputId, event.input.text);
      if (threadId === selected) {
        selectedInputs.add(event.inputId);
      }
      continue;
    }
    const { runId } = event;
    if (event._tag === 'AssistantMessageRecorded') {
      const texts = replies.get(runId) ?? [];
      texts.push(event.text);
      replies.set(runId, texts);
      continue;
    }
    let latest: Exchange;
    if (event._tag === 'RunStarted') {
      const { inputId } = event;
      byRun.set(runId, inputId);
      const first = exchanges.get(inputId);
      latest = {
        inputId,
        text: inputs.get(inputId)!,
        runId,
        startedAt: recordedAt,
        status: 'thinking',
        restartedAt: first?.endedAt,
      };
    } else {
      const run = exchanges.get(byRun.get(runId)!)!;
      const ended = { ...run, endedAt: recordedAt };
      if (event._tag === 'RunFailed') {
        latest =
          run.restartedAt && event.reason === retryStoppedReason
            ? { ...ended, status: 'cut-off' }
            : { ...ended, status: 'failed', reason: event.reason };
      } else {
        latest = { ...ended, status: event._tag === 'RunCompleted' ? 'completed' : 'stopped' };
      }
    }
    exchanges.set(latest.inputId, latest);
    rows.delete(threadId);
    rows.set(threadId, {
      topicId: filings.get(threadId)?.topicId ?? null,
      pinned: filings.get(threadId)?.pinned ?? false,
      threadId,
      title: titles.get(threadId)!,
      activityAt: recordedAt,
      latest,
    });
  }
  const transcript: Array<TranscriptEntry> = [];
  for (const id of selectedInputs) {
    const entry = exchanges.get(id);
    if (entry) {
      transcript.push({ ...entry, replies: replies.get(entry.runId) ?? [] });
    }
  }
  return { topics, threads: [...rows.values()].reverse(), transcript };
}
