import type { PairingRow } from './list.tsx';
import type { FilingEdit } from '../../filing.ts';
import type { MessageContent } from './draft-attachments.ts';
import { fetchServerSentEvents } from '@tanstack/ai-react';
import { ScheduleProposal } from '@odin/core/schedules/model';
import { ScheduleRule } from '@odin/core/schedules/rules';
import { Effect, Schema } from 'effect';
import { useCallback, useEffect, useState } from 'react';

const attachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
  url: Schema.String,
});
const approval = Schema.Struct({
  id: Schema.String,
  toolCallId: Schema.String,
  toolName: Schema.String,
  request: Schema.String,
  approve: Schema.String,
  deny: Schema.String,
  question: Schema.optionalKey(Schema.String),
  arguments: Schema.optionalKey(Schema.String),
  why: Schema.Union([
    Schema.Struct({
      source: Schema.Literal('policy'),
      rule: Schema.Union([
        Schema.Struct({ source: Schema.Literal('file'), rule: Schema.Number }),
        Schema.Struct({ source: Schema.Literal('default'), row: Schema.String }),
      ]),
      raisedForUnreadableRule: Schema.Boolean,
    }),
    Schema.Struct({ source: Schema.Literal('judge'), reason: Schema.String }),
    Schema.Struct({
      source: Schema.Literal('owner-choice'),
      choice: Schema.Literals(['title', 'topic', 'schedule']),
    }),
  ]),
  requestedAt: Schema.String,
  afterReplies: Schema.Number,
  state: Schema.Literals(['waiting', 'approved', 'declined', 'retired']),
  answeredAt: Schema.optional(Schema.String),
  waitedMs: Schema.optional(Schema.Number),
  proposal: Schema.optionalKey(ScheduleProposal),
});
const exchange = {
  inputId: Schema.String,
  caller: Schema.optionalKey(Schema.String),
  askedAt: Schema.optionalKey(Schema.String),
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
  approvals: Schema.optional(Schema.Array(approval)),
};
const reportLine = {
  scheduleId: Schema.String,
  scheduleName: Schema.String,
  executionId: Schema.String,
  author: Schema.Literals(['scheduler', 'agent']),
  deliveredAt: Schema.String,
};
const noPairing: ReadonlyArray<PairingRow> = [];
const decodeView = Schema.decodeUnknownSync(
  Schema.Struct({
    topics: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        revision: Schema.String,
        members: Schema.Number,
      }),
    ),
    threads: Schema.Array(
      Schema.Struct({
        threadId: Schema.String,
        topicId: Schema.NullOr(Schema.String),
        pinned: Schema.Boolean,
        settledAt: Schema.NullOr(Schema.String),
        autoSettledSequence: Schema.optionalKey(Schema.Number),
        title: Schema.String,
        titleFromAttachment: Schema.Boolean,
        activityAt: Schema.String,
        latest: Schema.optionalKey(Schema.Struct(exchange)),
        report: Schema.optionalKey(Schema.Struct(reportLine)),
      }),
    ),
    // A server from before Schedules sends none.
    // Executions waiting for the owner, which the Schedules entry counts.
    schedulesWaiting: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
    // Pairing requests waiting for the owner. A server from before Callers sends none.
    pairing: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, requestedAt: Schema.String }),
    ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    reports: Schema.Array(
      Schema.Struct({
        ...reportLine,
        text: Schema.String,
        afterInput: Schema.NullOr(Schema.String),
        ranAt: Schema.String,
        rule: Schema.NullOr(ScheduleRule),
      }),
    ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    transcript: Schema.Array(
      Schema.Struct({
        ...exchange,
        replies: Schema.Array(Schema.String),
        compactions: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              at: Schema.String,
              afterTools: Schema.Number,
              summary: Schema.String,
            }),
          ),
        ),
        // A server from before tool calls sends none.
        toolCalls: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            startedAt: Schema.optional(Schema.String),
            endedAt: Schema.optional(Schema.String),
            outcome: Schema.optional(Schema.Literals(['returned', 'failed', 'cut-off', 'not-run'])),
            durationMs: Schema.optional(Schema.NullOr(Schema.Number)),
            change: Schema.optional(Schema.String),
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
const decodeAnswered = Schema.decodeUnknownSync(
  Schema.Struct({
    activeRun: Schema.NullOr(Schema.Struct({ runId: Schema.String, run: Schema.String })),
  }),
);
/**
 * Sends the owner's answer to an Approval (docs/thread-store.md, "Waiting for
 * the owner"). Answers the live output to follow when the answer continues
 * the Run, or null while the Run still waits on another Approval.
 */
export async function answerApproval(
  threadId: string,
  approvalId: string,
  answer: 'approved' | 'declined',
) {
  const response = await checked(
    await fetch('/api/chat/approval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId, approvalId, answer }),
    }),
  );
  return decodeAnswered(await response.json()).activeRun;
}
/**
 * Runs a Caller's Request again, under its Caller (docs/thread-store.md,
 * "Requests"). `inputId` is the Input the page shows as the Thread's latest.
 */
export async function runRequestAgain(threadId: string, inputId: string) {
  await checked(
    await fetch('/api/requests/again', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId, inputId, runId: crypto.randomUUID() }),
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
  const [logins, setLogins] = useState(0);
  const [loginEnded, setLoginEnded] = useState<number>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  // Reads again. Only that read says whether the new login holds.
  const loggedIn = useCallback(() => setLogins((value) => value + 1), []);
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
        const refused = response.status === 401;
        if (!refused && response.status !== 304) {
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
          setLoginEnded(refused ? logins : undefined);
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
  }, [selected, revision, logins, refresh]);
  return {
    view: snapshot?.selected === selected ? snapshot : undefined,
    rows: snapshot?.threads,
    topics: snapshot?.topics ?? [],
    schedulesWaiting: snapshot?.schedulesWaiting ?? 0,
    pairing: snapshot?.pairing ?? noPairing,
    error,
    /** The count of the login that the server no longer accepts, if it asks for one. The last view stays. */
    loginEnded,
    loggedIn,
    refresh,
  };
}

const connection = fetchServerSentEvents('/api/chat');

/** The name of the chunk that ends the live output of a Run that waits for the owner. */
const runWaitingNotice = 'odin.run-waiting';

// Joining by live output isolates late chunks from a Thread the owner just
// left. A Run that continued after a restart or an answer names a new live
// output, so the view's `liveOutput`, never the Run id, is what to follow.
// A live output that ends with the waiting notice is a Run that waits, not
// one that failed: the page reads the view again and stops following.
// Abort detaches this reader, never the model request.
export function useLiveReply(liveOutput: string | undefined, refresh: () => void) {
  const [live, setLive] = useState<{ id: string; text: string; waiting?: boolean }>();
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
          if (chunk.type === 'CUSTOM' && chunk.name === runWaitingNotice) {
            setLive({ id, text, waiting: true });
            refresh();
            return;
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
  const current = live?.id === liveOutput ? live : undefined;
  return { text: current?.text, waiting: current?.waiting === true };
}
