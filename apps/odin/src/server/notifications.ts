import { approvalArgument, isPrivateHistory } from '@odin/core';
import type { NtfyChannel, ThreadStore } from '@odin/core';
import { defaultStringifySearch } from '@tanstack/react-router';
import type { Scope } from 'effect';
import { Data, Effect, Option, PubSub } from 'effect';
import { readSettings } from './settings-store.ts';

// A notification tells the owner that an Approval waits (docs/configuration.md,
// "Notifications"). Odin writes every word of it. Sending is best effort: a
// send that fails is logged as a warning, on standard error as the server's
// other warnings are, and changes nothing, so the Run still waits.

/** What the owner is told when an Approval is recorded. */
export interface ApprovalNotice {
  readonly title: string;
  readonly body: string;
  /** Opens the Thread in the chat page. Absent when the server has no public address. */
  readonly link?: string;
}

/** A send that did not reach the channel, with why. */
export class NotificationFailed extends Data.TaggedError('NotificationFailed')<{
  readonly message: string;
}> {}

/** One way to reach the owner. A second channel is another implementation of this. */
export interface NotificationChannel {
  readonly name: string;
  readonly send: (notice: ApprovalNotice) => Effect.Effect<void, NotificationFailed>;
}

/** How long a send may take before it counts as failed. */
const sendTimeoutMs = 10_000;

/**
 * Why a request did not reach the server, in words that cannot carry the URL
 * or a header: the system's error code, such as ECONNREFUSED, or the error's name.
 */
function unreachableReason(cause: unknown): string {
  const inner = cause instanceof Error ? cause.cause : undefined;
  const code =
    typeof inner === 'object' && inner !== null && 'code' in inner ? inner.code : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)
    ? code
    : cause instanceof Error
      ? cause.name
      : 'unknown error';
}

/**
 * Publishes to an ntfy topic with ntfy's JSON form, which carries any text in
 * the title. A failed send's message names only the server's origin and a
 * fixed reason, so no user name, password, query or token reaches the log.
 */
export function ntfyChannel(
  channel: NtfyChannel,
  env: Readonly<Record<string, string | undefined>>,
  { timeoutMs = sendTimeoutMs }: { readonly timeoutMs?: number } = {},
): NotificationChannel {
  const server = URL.parse(channel.url)?.origin ?? 'The ntfy server';
  return {
    name: 'ntfy',
    send: (notice) =>
      Effect.gen(function* () {
        const token = channel.tokenEnv === undefined ? undefined : env[channel.tokenEnv];
        if (channel.tokenEnv !== undefined && !token) {
          return yield* new NotificationFailed({
            message: `${channel.tokenEnv} is not set. Set it to the ntfy access token, or remove tokenEnv.`,
          });
        }
        const headers = new Headers({ 'Content-Type': 'application/json' });
        if (token !== undefined) {
          // A token with a line break or another character a header cannot
          // carry is refused here, by name, so its value never reaches a log.
          yield* Effect.try({
            try: () => headers.set('Authorization', `Bearer ${token}`),
            catch: () =>
              new NotificationFailed({
                message: `${channel.tokenEnv} holds a value that cannot be sent as a header, such as one with a line break. Set it to the ntfy access token alone.`,
              }),
          });
        }
        const published = { topic: channel.topic, title: notice.title, message: notice.body };
        const message =
          notice.link === undefined ? published : { ...published, click: notice.link };
        const response = yield* Effect.tryPromise({
          try: () =>
            fetch(channel.url, {
              method: 'POST',
              headers,
              body: JSON.stringify(message),
              signal: AbortSignal.timeout(timeoutMs),
            }),
          catch: (cause) =>
            new NotificationFailed({
              message:
                cause instanceof Error && cause.name === 'TimeoutError'
                  ? `${server} did not answer within ${timeoutMs / 1000}s.`
                  : `${server} could not be reached (${unreachableReason(cause)}).`,
            }),
        });
        if (!response.ok) {
          return yield* new NotificationFailed({
            message: `${server} answered ${response.status}.`,
          });
        }
      }),
  };
}

/** The chat page's address for a Thread at `origin`, or none without a public address. */
export function threadLink(origin: string | undefined, threadId: string): string | undefined {
  const base = origin === undefined || origin === '' ? null : URL.parse(origin);
  return base === null || !['http:', 'https:'].includes(base.protocol)
    ? undefined
    : new URL(`/chat${defaultStringifySearch({ thread: threadId })}`, base).href;
}

/**
 * The chat page's address for one execution of a Schedule at `origin`: its
 * run page, where the owner answers its Approval. An execution's private
 * history is never opened as a Thread.
 */
export function executionLink(
  origin: string | undefined,
  scheduleId: string,
  executionId: string,
): string | undefined {
  const base = origin === undefined || origin === '' ? null : URL.parse(origin);
  return base === null || !['http:', 'https:'].includes(base.protocol)
    ? undefined
    : new URL(
        `/chat${defaultStringifySearch({ schedules: true, schedule: scheduleId, page: 'run', run: executionId })}`,
        base,
      ).href;
}

/** The notice for one Approval: the Agent by name, the Thread's title and the request sentence. */
export function approvalNotice({
  agentName,
  caller,
  threadTitle,
  request,
  link,
}: {
  readonly agentName: string;
  /** The Caller whose Request led to the call, named first: the title can be its own words. */
  readonly caller?: string;
  readonly threadTitle: string;
  readonly request: string;
  readonly link: string | undefined;
}): ApprovalNotice {
  const notice = {
    title: `${agentName} needs your approval`,
    body: [
      ...(caller === undefined ? [] : [`${approvalArgument(caller)} asked for this.`]),
      approvalArgument(threadTitle),
      request,
    ].join('\n'),
  };
  return link === undefined ? notice : { ...notice, link };
}

/**
 * Sends one notice through `channel` for each Approval the store records from
 * now on, for as long as `Scope` lasts. Subscribing happens before this
 * returns, so an Approval recorded right after is not missed.
 */
export function notifyApprovals({
  store,
  channel,
  origin,
}: {
  readonly store: typeof ThreadStore.Service;
  readonly channel: NotificationChannel;
  readonly origin: string | undefined;
}): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    const committed = yield* store.subscribe;
    const notify = (event: {
      threadId: string;
      runId: string;
      approvalId: string;
      request: string;
    }) =>
      Effect.gen(function* () {
        const thread = Option.getOrUndefined(yield* store.thread(event.threadId));
        const filing =
          thread === undefined
            ? undefined
            : Option.getOrUndefined(
                yield* store.threadFiling({
                  agentName: thread.agentName,
                  threadId: event.threadId,
                }),
              );
        // A Schedule's execution asks from its private history: name the Schedule.
        const execution =
          thread !== undefined && isPrivateHistory(thread.agentName)
            ? Option.getOrUndefined(yield* store.execution(event.threadId))
            : undefined;
        const saved = yield* readSettings(store);
        const principal = Option.getOrUndefined(yield* store.runPrincipal(event.runId));
        yield* channel.send(
          approvalNotice({
            agentName: saved.identity.name,
            ...(principal?.kind === 'caller' && { caller: principal.name }),
            threadTitle: execution?.scope.definition.name ?? filing?.title ?? '',
            request: event.request,
            link:
              execution === undefined
                ? threadLink(origin, event.threadId)
                : executionLink(origin, execution.scheduleId, execution.id),
          }),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            console.error(
              `Odin could not send the ${channel.name} notification for Approval ${event.approvalId}: ${error.message}`,
            ),
          ),
        ),
        // A send that dies must not end the notifier: the next Approval is
        // still notified. The warning names the error's kind only, since its
        // text may hold what was being sent.
        Effect.catchDefect((defect) =>
          Effect.sync(() =>
            console.error(
              `Odin could not send the ${channel.name} notification for Approval ${event.approvalId}: an unexpected error (${defect instanceof Error ? defect.name : 'unknown'}).`,
            ),
          ),
        ),
      );
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.flatMap(PubSub.take(committed), ({ event }) =>
          event._tag === 'ApprovalRequested'
            ? notify({
                threadId: event.threadId,
                runId: event.runId,
                approvalId: event.approvalId,
                request: event.text.request,
              })
            : Effect.void,
        ),
      ),
    );
  });
}
