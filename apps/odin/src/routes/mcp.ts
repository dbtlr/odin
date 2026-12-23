import { createFileRoute } from '@tanstack/react-router';
import { Effect } from 'effect';
import { respondToMcp } from '../server/chat.ts';

// Odin's MCP server (docs/configuration.md, "Odin's MCP server").
export const Route = createFileRoute('/mcp')({
  server: {
    handlers: {
      ANY: ({ request }) => Effect.runPromise(respondToMcp(request)),
    },
  },
});
