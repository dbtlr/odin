import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToChat } from '../../server/chat.ts';

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: ({ request }) => Effect.runPromise(respondToChat(request)),
    },
  },
});
