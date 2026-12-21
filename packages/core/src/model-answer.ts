import type { StreamChunk } from '@tanstack/ai';
import { Clock, Effect, Option, Ref, Stream } from 'effect';

/**
 * What a Model call streamed: the text of each message, whether the model
 * finished cleanly, its usage and finish reason, why it did not finish, and
 * when its first chunk came.
 */
export interface ModelAnswer {
  readonly texts: ReadonlyMap<string, string>;
  readonly finished: boolean;
  readonly usage: unknown;
  readonly finishReason: string | null;
  readonly error: string | null;
  readonly firstChunkAt: number | undefined;
}

export const nothingHeard: ModelAnswer = {
  texts: new Map(),
  finished: false,
  usage: null,
  finishReason: null,
  error: null,
  firstChunkAt: undefined,
};

/** Folds one chunk of a Model call into what was heard, at time `at`. */
function hear(heard: ModelAnswer, chunk: StreamChunk, at: number): ModelAnswer {
  const timed = { ...heard, firstChunkAt: heard.firstChunkAt ?? at };
  switch (chunk.type) {
    case 'TEXT_MESSAGE_CONTENT':
      return {
        ...timed,
        texts: new Map(timed.texts).set(
          chunk.messageId,
          (timed.texts.get(chunk.messageId) ?? '') + chunk.delta,
        ),
      };
    case 'RUN_FINISHED':
      return {
        ...timed,
        finished: timed.error === null,
        usage: chunk.usage ?? null,
        finishReason: chunk.finishReason ?? chunk.metadata?.tanstack?.finishReason ?? null,
      };
    case 'RUN_ERROR':
      return { ...timed, finished: false, error: chunk.message };
    default:
      return timed;
  }
}

/**
 * Collect a tool-free Model call, keeping partial text for its record even on
 * timeout. A caller that must also keep it when the call is interrupted passes
 * its own `hearing`, which holds what was heard so far.
 */
export function collectAnswer<E extends { readonly message: string }>(
  chunks: Stream.Stream<StreamChunk, E>,
  timeoutMs: number,
  name: string,
  hearing?: Ref.Ref<ModelAnswer>,
) {
  return Effect.gen(function* () {
    // Heard chunk by chunk, so a call cut short keeps what it had streamed.
    const heardSoFar = hearing ?? (yield* Ref.make(nothingHeard));
    const listened = yield* Stream.runForEach(chunks, (chunk) =>
      Effect.flatMap(Clock.currentTimeMillis, (at) =>
        Ref.update(heardSoFar, (heard) => hear(heard, chunk, at)),
      ),
    ).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.message || String(error))),
      Effect.timeoutOption(timeoutMs),
    );
    const streamed = yield* Ref.get(heardSoFar);
    const cutShort = Option.match(listened, {
      onNone: () => `${name} did not answer within ${timeoutMs} milliseconds.`,
      onSome: (failure) => failure,
    });
    const heard = cutShort === null ? streamed : { ...streamed, finished: false, error: cutShort };
    return { heard, timedOut: Option.isNone(listened), cutShort: cutShort !== null };
  });
}

/**
 * The text of a request body as `fetch` was given it, when it is text or
 * bytes. The OpenAI-compatible adapter sends its JSON as a string.
 */
export function bodyText(init: RequestInit | undefined): string | undefined {
  const body = init?.body;
  if (typeof body === 'string') {
    return body;
  }
  return ArrayBuffer.isView(body) ? new TextDecoder().decode(body) : undefined;
}
