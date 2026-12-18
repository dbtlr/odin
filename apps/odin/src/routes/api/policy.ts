import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToPolicy } from '../../server/policy-routes.ts';

// The owner's Policy (docs/thread-store.md, "Editing the Policy").
export const Route = createFileRoute('/api/policy')({
  server: {
    handlers: {
      GET: () => Effect.runPromise(respondToPolicy()),
      POST: ({ request }) => Effect.runPromise(respondToPolicy(request)),
    },
  },
});
