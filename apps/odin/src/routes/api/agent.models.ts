import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToModels } from '../../server/settings.ts';

export const Route = createFileRoute('/api/agent/models')({
  server: { handlers: { GET: ({ request }) => Effect.runPromise(respondToModels(request)) } },
});
