import type entry from './server.ts';
import { listen } from './listener.ts';

function isServerBuild(value: unknown): value is { default: typeof entry } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'default' in value &&
    typeof value.default === 'object' &&
    value.default !== null &&
    'fetch' in value.default &&
    typeof value.default.fetch === 'function'
  );
}

await listen(process.env, async () => {
  const path = new URL('../dist/server/server.js', import.meta.url);
  const build: unknown = await import(path.href);
  if (!isServerBuild(build)) {
    throw new Error('Rebuild Odin with pnpm --filter @odin/odin run build.');
  }
  return build.default.fetch;
});
