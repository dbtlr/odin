import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToPair } from '../server/caller-routes.ts';

// A session starts pairing (docs/configuration.md, "Pair a Caller").
export const Route = createFileRoute('/mcp/pair')({
  server: {
    handlers: {
      POST: ({ request }) => Effect.runPromise(respondToPair(request)),
    },
  },
});
