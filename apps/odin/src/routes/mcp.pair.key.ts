import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToPairKey } from '../server/caller-routes.ts';

// A session collects its key (docs/configuration.md, "Pair a Caller").
export const Route = createFileRoute('/mcp/pair/key')({
  server: {
    handlers: {
      POST: ({ request }) => Effect.runPromise(respondToPairKey(request)),
    },
  },
});
