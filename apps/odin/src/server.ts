import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server';
import { openThreadStoreAtBoot } from './server/chat.ts';
import { guard } from './server/login.ts';

// Recovery at boot (docs/thread-store.md): opening the Thread store as this
// entry loads settles the Runs that a stopped process left running. Under the
// development server and under `vp preview`, the entry loads at the first
// request of any kind.
void openThreadStoreAtBoot();

const handler = createStartHandler(defaultStreamHandler);

export default createServerEntry({
  fetch: (request, options) => guard(request, () => handler(request, options)),
});
