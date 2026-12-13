import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToThreads } from '../../server/chat.ts';

import { respondToFiling } from '../../server/filing.ts';
export const Route = createFileRoute('/api/threads')({
  server: {
    handlers: {
      POST: ({ request }) => Effect.runPromise(respondToFiling(request)),
      GET: ({ request }) => Effect.runPromise(respondToThreads(request)),
    },
  },
});
