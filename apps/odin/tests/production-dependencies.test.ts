import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';
import app from '../package.json' with { type: 'json' };

// The build leaves a package that the app names for Node to load at run time,
// and `@odin/core` is built into the app. So a package that either one's source
// loads must not be one a production install of the app leaves out.
const repository = fileURLToPath(new URL('../../..', import.meta.url));
const loaded =
  /^(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?'((?:@[^/']+\/)?[^./'][^/']*)/gm;

test('no source the server runs loads a package that a production install leaves out', () => {
  const sources = globSync(['apps/odin/src/**/*.{ts,tsx}', 'packages/core/src/**/*.ts'], {
    cwd: repository,
  });
  const packages = new Set(
    sources.flatMap((source) =>
      [...readFileSync(`${repository}/${source}`, 'utf8').matchAll(loaded)].map(([, name]) => name),
    ),
  );

  expect(packages).toContain('effect');
  expect(Object.keys(app.devDependencies).filter((name) => packages.has(name))).toEqual([]);
});
