import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server';
import { openThreadStoreAtBoot } from './server/chat.ts';

// Recovery at boot (docs/thread-store.md): opening the Thread store as this
// entry loads settles the Runs that a stopped process left running. Under the
// development server and under `vp preview`, the entry loads at the first
// request of any kind.
void openThreadStoreAtBoot();

export default createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });
