import { createFileRoute } from '@tanstack/react-router';
import { serviceWorker } from '../server/offline.tsx';

export const Route = createFileRoute('/sw.js')({
  server: { handlers: { GET: serviceWorker } },
});
