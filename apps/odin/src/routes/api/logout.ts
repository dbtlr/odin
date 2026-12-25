import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToLogout } from '../../server/login.ts';

export const Route = createFileRoute('/api/logout')({
  server: { handlers: { POST: ({ request }) => Effect.runPromise(respondToLogout(request)) } },
});
