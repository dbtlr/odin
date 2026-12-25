import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToLogin } from '../../server/login.ts';

export const Route = createFileRoute('/api/login')({
  server: { handlers: { POST: ({ request }) => Effect.runPromise(respondToLogin(request)) } },
});
