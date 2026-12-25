import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToHealth } from '../server/chat.ts';

const answer = () => Effect.runPromise(respondToHealth());

// The health check (docs/configuration.md, "Health").
export const Route = createFileRoute('/health')({
  server: { handlers: { GET: answer, HEAD: answer } },
});
