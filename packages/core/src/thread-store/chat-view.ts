import { attachmentUrl } from '../attachments.ts';
import type { AttachmentRef } from '../attachments.ts';
import { cutOffTwiceReason, retryStoppedReason } from './decider.ts';
import type { Filing, Topic } from './decider.ts';
import type { InputContent, StoredEvent } from './events.ts';

/** An Attachment as the chat page shows it, with the route that reads its bytes. */
export interface ExchangeAttachment extends AttachmentRef {
  readonly url: string;
}

export interface Exchange {
  readonly inputId: string;
  /** The owner's message, empty when it has only attachments. */
  readonly text: string;
  readonly attachments: ReadonlyArray<ExchangeAttachment>;
  readonly runId: string;
  /** The live output a client follows for this Run: its own id until it continues after a restart. */
  readonly liveOutput: string;
  readonly startedAt: string;
  readonly restartedAt?: string;
  readonly endedAt?: string;
  readonly status: 'thinking' | 'replying' | 'completed' | 'stopped' | 'failed' | 'cut-off';
  readonly reason?: string;
}
export interface ThreadSummary extends Filing {
  readonly threadId: string;
  /** The first Input's text, or its first attachment's name when it has no text. */
  readonly title: string;
  /** Whether `title` is an attachment's name. */
  readonly titleFromAttachment: boolean;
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

/** A Thread's title from its first Input. */
function titleOf(input: InputContent): { title: string; titleFromAttachment: boolean } {
  const named = input.attachments[0];
  return input.text === '' && named !== undefined
    ? { title: named.name, titleFromAttachment: true }
    : { title: input.text, titleFromAttachment: false };
}

// A Run that recovery continues keeps its id and names a new live output. A
// log from before continuation can hold a retry, another Run for the same
// Input: replacing the value in insertion order keeps the owner's message in
// place, with just one outcome.
export function chatViewOf(
  events: ReadonlyArray<StoredEvent>,
  selected: string | undefined,
  topics: ReadonlyArray<Topic>,
  filings: ReadonlyMap<string, Filing>,
): ChatView {
  const titles = new Map<string, ReturnType<typeof titleOf>>();
  const inputs = new Map<string, Pick<Exchange, 'text' | 'attachments'>>();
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
      event._tag === 'ThreadPinSet' ||
      event._tag === 'ThreadSettled' ||
      event._tag === 'ThreadReturned'
    ) {
      continue;
    }
    const { threadId } = event;
    if (event._tag === 'InputReceived') {
      if (!titles.has(threadId)) {
        titles.set(threadId, titleOf(event.input));
      }
      inputs.set(event.inputId, {
        text: event.input.text,
        attachments: event.input.attachments.map((ref) => ({ ...ref, url: attachmentUrl(ref.id) })),
      });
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
        ...inputs.get(inputId)!,
        runId,
        liveOutput: runId,
        startedAt: recordedAt,
        status: 'thinking',
        restartedAt: first?.endedAt,
      };
    } else if (event._tag === 'RunContinued') {
      const run = exchanges.get(byRun.get(runId)!)!;
      // The restart lost what the Run had streamed, so its reply is timed
      // from the continuation, as a retry's was.
      latest = {
        ...run,
        liveOutput: event.liveOutputId,
        startedAt: recordedAt,
        restartedAt: recordedAt,
      };
    } else {
      const run = exchanges.get(byRun.get(runId)!)!;
      const ended = { ...run, endedAt: recordedAt };
      if (event._tag === 'RunFailed') {
        latest =
          event.reason === cutOffTwiceReason ||
          (run.restartedAt && event.reason === retryStoppedReason)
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
      settledAt: filings.get(threadId)?.settledAt ?? null,
      threadId,
      ...titles.get(threadId)!,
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
