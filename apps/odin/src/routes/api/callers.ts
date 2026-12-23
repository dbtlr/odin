import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToCallers } from '../../server/caller-routes.ts';

// The owner's Callers (docs/thread-store.md, "Managing Callers").
export const Route = createFileRoute('/api/callers')({
  server: {
    handlers: {
      GET: () => Effect.runPromise(respondToCallers()),
      POST: ({ request }) => Effect.runPromise(respondToCallers(request)),
    },
  },
});
