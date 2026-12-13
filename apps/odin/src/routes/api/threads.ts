import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToThreads } from '../../server/chat.ts';

export const Route = createFileRoute('/api/threads')({
  server: { handlers: { GET: ({ request }) => Effect.runPromise(respondToThreads(request)) } },
});
