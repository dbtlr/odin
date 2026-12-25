import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vite-plus/test';
import { loadPages } from '../src/components/pages-on-demand.tsx';
import { getRouter } from '../src/router.tsx';
import { Route } from '../src/routes/chat.tsx';

interface ChatOptions {
  readonly firstUse?: boolean;
  readonly url?: string;
  readonly phone?: boolean;
  /** Whether the server has a login. */
  readonly login?: boolean;
}

// Renders the chat route in jsdom, at desktop width unless `phone` is set.
export async function openChat({
  firstUse = false,
  url = '/chat?thread=one',
  phone = false,
  login = false,
}: ChatOptions = {}) {
  if (!firstUse) {
    localStorage.setItem('odin.theme', JSON.stringify({ theme: 'Fjord' }));
  }
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('max-width'),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('scrollTo', vi.fn());
  const router = getRouter();
  router.update({ history: createMemoryHistory({ initialEntries: [url] }) });
  // The memory router mounts in a div and has no server function transport.
  Route.options.loader = async () => ({
    identity: { name: 'Mira', initial: 'M', avatarUrl: undefined },
    login,
  });
  Object.assign(router.routeTree.options, { shellComponent: undefined });
  // Load the lazy route and the on-demand pages first, so a cold start doesn't
  // spend findByRole's timeout.
  await router.load();
  await loadPages();
  render(<RouterProvider router={router} />);
  return { user: userEvent.setup(), router };
}
