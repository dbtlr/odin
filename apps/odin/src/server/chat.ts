import { configPath, loadOdinConfig, startRun, textAdapterFor } from '@odin/core';
import { chatParamsFromRequestBody, toServerSentEventsResponse } from '@tanstack/ai';
import { Data, Effect, Stream } from 'effect';

/** A request body that is not JSON, or not an AG-UI run input. */
class BadChatRequest extends Data.TaggedError('BadChatRequest')<{ readonly message: string }> {}

/**
 * Answers a chat request: starts one Run for the configured Agent and streams
 * its chunks as Server-Sent Events. A configuration problem answers 500 with
 * the message that says what to fix; a malformed request answers 400.
 */
export function respondToChat(request: Request): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const params = yield* Effect.tryPromise({
      try: async () => chatParamsFromRequestBody(await request.json()),
      catch: (cause) => new BadChatRequest({ message: String(cause) }),
    });
    const config = yield* loadOdinConfig(configPath({ env: process.env, cwd: process.cwd() }));
    const adapter = yield* textAdapterFor({ model: config.agent.model, env: process.env });
    const run = startRun({
      agent: config.agent,
      adapter,
      messages: params.messages,
      threadId: params.threadId,
      runId: params.runId,
    });
    return toServerSentEventsResponse(Stream.toAsyncIterable(run));
  }).pipe(
    Effect.catchTags({
      BadChatRequest: (error) =>
        Effect.succeed(Response.json({ error: error.message }, { status: 400 })),
      ConfigError: (error) =>
        Effect.sync(() => {
          console.error(error.message);
          return Response.json({ error: error.message }, { status: 500 });
        }),
    }),
  );
}
