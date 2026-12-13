import { ThemeHead } from '../theme/head.tsx';
import { Button } from '@ui-sdk/react/button';
import { renderToStaticMarkup } from 'react-dom/server';
import styles from '../pwa/offline.css?inline';
import mark from '../pwa/open-loop.svg?inline';
import worker from '../pwa/worker.js?raw';

// Keep the fallback inside the worker so it needs neither a cached chat response nor a second fetch.
const page =
  '<!doctype html>' +
  renderToStaticMarkup(
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Can’t reach Odin</title>
        <style>{styles}</style>
        <ThemeHead />
      </head>
      <body>
        <main>
          <img src={mark} alt="" width="48" height="48" />
          <h1>Can’t reach Odin</h1>
          <p>Check your connection to&nbsp;the tailnet, then try again.</p>
          <Button className="solid">Retry</Button>
        </main>
        <script>
          {"document.querySelector('button').addEventListener('click', () => location.reload())"}
        </script>
      </body>
    </html>,
  );

const script = `self.offlinePage = ${JSON.stringify(page)};\n${worker}`;

export function serviceWorker() {
  return new Response(script, {
    headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' },
  });
}
