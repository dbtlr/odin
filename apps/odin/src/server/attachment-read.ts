import { ThreadStore } from '@odin/core';
import { isContentId } from '@odin/core/attachments';
import { Context, Effect, Option } from 'effect';
import { threadStoreFor } from './chat.ts';
import { loadConfig } from './config.ts';

/**
 * Answers a read of one attachment's bytes (docs/thread-store.md, "Reading an
 * attachment"). Content never changes for its id, so the answer is cached for
 * good, and its stored type is never sniffed, so a text file never runs as a page.
 */
export function respondWithAttachment(id: string): Effect.Effect<Response> {
  return Effect.gen(function* () {
    if (!isContentId(id)) {
      return Response.json(
        { error: 'An attachment id is 64 lowercase hexadecimal characters.' },
        { status: 400 },
      );
    }
    const config = yield* loadConfig;
    const store = Context.get(yield* threadStoreFor(config), ThreadStore);
    const found = yield* store.attachmentContent(id);
    if (Option.isNone(found)) {
      return Response.json({ error: 'No attachment has this id.' }, { status: 404 });
    }
    const { contentType, bytes } = found.value;
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(error.message);
        return Response.json({ error: error.message }, { status: 500 });
      }),
    ),
  );
}
