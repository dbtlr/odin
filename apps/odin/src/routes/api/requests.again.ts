import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToRunAgain } from '../../server/chat.ts';

// The owner's Run again on a Request posts here (docs/thread-store.md, "Requests").
export const Route = createFileRoute('/api/requests/again')({
  server: {
    handlers: {
      POST: ({ request }) => Effect.runPromise(respondToRunAgain(request)),
    },
  },
});
