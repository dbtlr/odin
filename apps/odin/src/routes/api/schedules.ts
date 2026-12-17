import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToScheduleChange, respondToSchedules } from '../../server/schedule-routes.ts';

// The owner's Schedules (docs/thread-store.md, "Managing Schedules").
export const Route = createFileRoute('/api/schedules')({
  server: {
    handlers: {
      GET: ({ request }) => Effect.runPromise(respondToSchedules(request)),
      POST: ({ request }) => Effect.runPromise(respondToScheduleChange(request)),
    },
  },
});
