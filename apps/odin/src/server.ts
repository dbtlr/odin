import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server';
import { openThreadStoreAtBoot } from './server/chat.ts';

// Recovery at boot (docs/thread-store.md): this entry loads when a built
// server process starts, and at the first request under the development
// server. Opening the Thread store then settles the Runs that a stopped
// process left running.
void openThreadStoreAtBoot();

export default createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });
