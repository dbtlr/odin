import { StartClient } from '@tanstack/react-start/client';
import { StrictMode, startTransition } from 'react';
import { hydrateRoot } from 'react-dom/client';

// TanStack Start's default client entry, except that a link straight to a
// Settings or Schedule page waits for that page's code before hydrating. The
// server sent the page rendered, and a data update that reaches it before its
// code arrives would replace it with the empty Suspense fallback. The import
// is dynamic so the entry shares no modules with the chat route.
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
