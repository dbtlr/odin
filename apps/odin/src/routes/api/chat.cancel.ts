import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToStop } from '../../server/chat.ts';

// The chat client's Stop posts here (docs/thread-store.md, "Stopping a Run").
export const Route = createFileRoute('/api/chat/cancel')({
  server: {
    handlers: {
      POST: ({ request }) => Effect.runPromise(respondToStop(request)),
    },
  },
});
