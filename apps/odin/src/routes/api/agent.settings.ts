import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToSettings } from '../../server/settings.ts';

export const Route = createFileRoute('/api/agent/settings')({
  server: {
    handlers: {
      GET: () => Effect.runPromise(respondToSettings()),
      POST: ({ request }) => Effect.runPromise(respondToSettings(request)),
    },
  },
});
