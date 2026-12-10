import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToChat, respondToChatQuery } from '../../server/chat.ts';

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      GET: ({ request }) => Effect.runPromise(respondToChatQuery(request)),
      POST: ({ request }) => Effect.runPromise(respondToChat(request)),
    },
  },
});
