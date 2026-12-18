import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToVerdicts } from '../../server/policy-routes.ts';

// The Judge's latest verdicts, which the Policy page lists (docs/thread-store.md, "Editing the Policy").
export const Route = createFileRoute('/api/policy/verdicts')({
  server: {
    handlers: {
      GET: () => Effect.runPromise(respondToVerdicts()),
    },
  },
});
