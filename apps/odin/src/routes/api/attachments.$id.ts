import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondWithAttachment } from '../../server/attachment-read.ts';

// An attachment's bytes by content id (docs/thread-store.md, "Reading an attachment").
export const Route = createFileRoute('/api/attachments/$id')({
  server: {
    handlers: {
      GET: ({ params }) => Effect.runPromise(respondWithAttachment(params.id)),
    },
  },
});
