import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToApproval } from '../../server/chat.ts';

// The owner's answer to an Approval posts here (docs/thread-store.md, "Waiting for the owner").
export const Route = createFileRoute('/api/chat/approval')({
  server: {
    handlers: {
      POST: ({ request }) => Effect.runPromise(respondToApproval(request)),
    },
  },
});
