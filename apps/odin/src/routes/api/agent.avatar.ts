import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondWithAvatar } from '../../server/agent-identity.ts';

// The configured avatar file (docs/configuration.md, "The Agent's identity").
export const Route = createFileRoute('/api/agent/avatar')({
  server: {
    handlers: {
      GET: () => Effect.runPromise(respondWithAvatar),
    },
  },
});
