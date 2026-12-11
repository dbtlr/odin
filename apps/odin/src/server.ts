import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server';
import { Effect } from 'effect';
import { agentIdentity } from './server/agent-identity.ts';
import { openThreadStoreAtBoot } from './server/chat.ts';

// Recovery at boot (docs/thread-store.md): opening the Thread store as this
// entry loads settles the Runs that a stopped process left running. Under the
// development server and under `vp preview`, the entry loads at the first
// request of any kind.
void openThreadStoreAtBoot();
// Checking the Agent's avatar and color here logs a bad value at start, not at the first page.
void Effect.runPromise(agentIdentity);

export default createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });
