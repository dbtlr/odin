import type { FilingEdit } from '../../filing.ts';
import type { MessageContent } from './draft-attachments.ts';
import { fetchServerSentEvents } from '@tanstack/ai-react';
import { Effect, Schema } from 'effect';
import { useCallback, useEffect, useState } from 'react';

const attachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
  url: Schema.String,
});
const exchange = {
  inputId: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(attachment),
  runId: Schema.String,
  liveOutput: Schema.String,
  startedAt: Schema.String,
  restartedAt: Schema.optional(Schema.String),
  endedAt: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  status: Schema.Literals([
    'thinking',
    'replying',
    'waiting',
    'completed',
    'stopped',
    'failed',
    'cut-off',
  ]),
};
const decodeView = Schema.decodeUnknownSync(
  Schema.Struct({
    topics: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, revision: Schema.String }),
    ),
    threads: Schema.Array(
      Schema.Struct({
        threadId: Schema.String,
        topicId: Schema.NullOr(Schema.String),
        pinned: Schema.Boolean,
        settledAt: Schema.NullOr(Schema.String),
        title: Schema.String,
        titleFromAttachment: Schema.Boolean,
        activityAt: Schema.String,
        latest: Schema.Struct(exchange),
      }),
    ),
    transcript: Schema.Array(
      Schema.Struct({
        ...exchange,
        replies: Schema.Array(Schema.String),
        // A server from before tool calls sends none.
        toolCalls: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            startedAt: Schema.optional(Schema.String),
            endedAt: Schema.optional(Schema.String),
            outcome: Schema.optional(Schema.Literals(['returned', 'failed', 'cut-off', 'not-run'])),
            durationMs: Schema.optional(Schema.NullOr(Schema.Number)),
          }),
        ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
      }),
    ),
  }),
);
const isExplanation = Schema.is(Schema.Struct({ error: Schema.String }));
async function checked(response: Response) {
  if (!response.ok) {
    const problem: unknown = await response.json().catch(() => null);
    throw new Error(
      isExplanation(problem)
        ? problem.error
        : 'The server returned ' + response.status + '. Try again.',
    );
  }
  return response;
}

// Non-loopback HTTP pages have getRandomValues but no randomUUID.
export function chatId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export async function editFiling(edit: FilingEdit) {
  const response = await checked(
    await fetch('/api/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(edit),
    }),
  );
  if (edit.action === 'create') {
    return Schema.decodeUnknownSync(Schema.Struct({ topicId: Schema.String }))(
      await response.json(),
    ).topicId;
  }
  return undefined;
}

export async function startMessage({
  threadId,
  content,
  topicId,
}: {
  readonly threadId: string;
  readonly content: MessageContent;
  readonly topicId?: string;
}) {
  const response = await checked(
    await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threadId,
        runId: chatId(),
        messages: [{ id: chatId(), role: 'user', content }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: { topicId },
      }),
    }),
  );
  // Detach from delivery only. The selected Run has a single reader, whether
  // started here, by another tab, or by recovery.
  void response.body?.cancel().catch(() => undefined);
}
export async function stopReply(threadId: string, runId: string) {
  await checked(
    await fetch('/api/chat/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId, runId }),
    }),
  );
}
export function explanation(error: unknown) {
  return error instanceof Error ? error.message : 'Could not reach the server. Try again.';
}

interface Snapshot extends ReturnType<typeof decodeView> {
  readonly selected?: string;
}
export function useThreads(selected?: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let tag: string | null = null;
    async function load() {
      try {
        const query = selected === undefined ? '' : '?threadId=' + encodeURIComponent(selected);
        const response = await fetch('/api/threads' + query, {
          signal,
          cache: 'no-store',
          headers: tag ? { 'If-None-Match': tag } : undefined,
        });
        if (response.status !== 304) {
          await checked(response);
          const view = decodeView(await response.json());
          if (signal.aborted) {
            return;
          }
          tag = response.headers.get('etag');
          setSnapshot({ ...view, selected });
        }
        if (!signal.aborted) {
          setError(undefined);
        }
      } catch (error_) {
        if (!signal.aborted) {
          setError(explanation(error_));
        }
      }
      if (!signal.aborted) {
        timer = window.setTimeout(() => void load(), 1500);
      }
    }
    void load();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [selected, revision, refresh]);
  return {
    view: snapshot?.selected === selected ? snapshot : undefined,
    rows: snapshot?.threads,
    topics: snapshot?.topics ?? [],
    error,
    refresh,
  };
}

const connection = fetchServerSentEvents('/api/chat');

// Joining by live output isolates late chunks from a Thread the owner just
// left. A Run that continued after a restart names a new live output, so the
// view's `liveOutput`, never the Run id, is what to follow. Abort detaches
// this reader, never the model request.
export function useLiveReply(liveOutput: string | undefined, refresh: () => void) {
  const [live, setLive] = useState<{ id: string; text: string }>();
  useEffect(() => {
    if (!liveOutput) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function follow(id: string) {
      let text = '';
      try {
        for await (const chunk of connection.joinRun(id, signal)) {
          if (signal.aborted) {
            return;
          }
          // A Run that calls tools writes a message per Model call; the stored
          // transcript joins them with a blank line, and so does the live one.
          if (chunk.type === 'TEXT_MESSAGE_START' && text !== '') {
            text += '\n\n';
          }
          if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
            text += chunk.delta;
            setLive({ id, text });
          }
        }
      } catch {
        // Re-read the durable outcome. A restart can have moved this Run to a new live output.
      }
      if (!signal.aborted) {
        refresh();
        timer = window.setTimeout(() => void follow(id), 2000);
      }
    }
    void follow(liveOutput);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [liveOutput, refresh]);
  return live?.id === liveOutput ? live?.text : undefined;
}
