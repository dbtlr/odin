import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';
import app from '../package.json' with { type: 'json' };

// The build leaves a package that the app names for Node to load at run time,
// and `@odin/core` is built into the app. A production install leaves out what
// the app lists only for development, so neither one's source may load that.
// The build itself fails on a package that the app does not list at all.
// TanStack Start is the exception: its plugin builds it into the app. Listed
// for production, it would bring the build tools into the image.
const builtIn = '@tanstack/react-start';
const repository = fileURLToPath(new URL('../../..', import.meta.url));
const loaded =
  /^(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?'((?:@[^/']+\/)?[^./'][^/']*)/gm;

test('no source the server runs loads a package that the app lists only for development', () => {
  const sources = globSync(['apps/odin/src/**/*.{ts,tsx}', 'packages/core/src/**/*.ts'], {
    cwd: repository,
  });
  const packages = new Set(
    sources.flatMap((source) =>
      [...readFileSync(`${repository}/${source}`, 'utf8').matchAll(loaded)].map(([, name]) => name),
    ),
  );

  expect(packages).toContain('effect');
  expect(packages.delete(builtIn)).toBe(true);
  expect(Object.keys(app.devDependencies).filter((name) => packages.has(name))).toEqual([]);
});
