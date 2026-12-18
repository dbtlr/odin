import { StartClient } from '@tanstack/react-start/client';
import { StrictMode, startTransition } from 'react';
import { hydrateRoot } from 'react-dom/client';

// TanStack Start's default client entry, except that when the address opens
// Settings or Schedules, it waits for every on-demand page's code before
// hydrating. The server sent the page rendered, and a data update that reaches
// it before its code arrives would replace it with the empty Suspense
// fallback. The import is dynamic so the on-demand pages, and the code only
// they use, stay out of the entry chunk.
if (/[?&](settings|schedules)=/.test(location.search)) {
  await import('./components/pages-on-demand.tsx')
    .then(({ loadPages }) => loadPages())
    .catch(() => {});
}

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <StartClient />
    </StrictMode>,
  );
});
