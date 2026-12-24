import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';

// Tailwind's base styles take the marker off every list, and WebKit then stops
// announcing it as a list unless its role says so (DESIGN.md, "Accessibility").
test('every list the app writes keeps its role without markers', () => {
  const source = fileURLToPath(new URL('../src', import.meta.url));
  const lists = readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.tsx'))
    .flatMap((path) =>
      [...readFileSync(join(source, path), 'utf8').matchAll(/<(?:ul|ol)\b[^>]*>/g)].map(
        ([tag]) => `${path}: ${tag}`,
      ),
    );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.filter((list) => !list.includes('role="list"'))).toEqual([]);
});
