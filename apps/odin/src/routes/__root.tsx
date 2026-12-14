import { ThemeHead } from '../theme/head.tsx';
import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      // HTML names the encoding "utf-8"; the rule targets Node encoding identifiers.
      // oxlint-disable-next-line unicorn/text-encoding-identifier-case
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Odin' },
    ],
    links: [
      { rel: 'manifest', href: '/manifest.json' },
      { rel: 'apple-touch-icon', href: '/icons/odin-apple-touch.png' },
      { rel: 'icon', href: '/icons/odin-tab.svg', type: 'image/svg+xml', sizes: 'any' },
    ],
  }),
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
        console.error('Odin could not register its offline page.', error);
      });
    }
  }, []);

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <ThemeHead />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
