import { readFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import packageJson from '../package.json' with { type: 'json' };
import { releaseNotes } from '../release/notes.ts';

// What a release is made of (docs/releasing.md).

const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), { encoding: 'utf8' });

const changelog = `# Changelog

About this file.

## 0.10.0

Tenth.

## 0.1.0

First, and **what to do**.

\`\`\`sh
## stop Odin
docker stop odin
\`\`\`

### A part of it

- One.
`;

test('the notes are the version’s own section of the changelog', () => {
  expect(releaseNotes({ tag: 'v0.1.0', version: '0.1.0', changelog })).toBe(
    'First, and **what to do**.\n\n```sh\n## stop Odin\ndocker stop odin\n```\n\n### A part of it\n\n- One.\n',
  );
  expect(releaseNotes({ tag: 'v0.10.0', version: '0.10.0', changelog })).toBe('Tenth.\n');
});

test.each([
  ['a tag of another version', { tag: 'v0.2.0', version: '0.1.0' }, 'v0.1.0'],
  ['a tag without its v', { tag: '0.1.0', version: '0.1.0' }, 'v0.1.0'],
  ['a tag with more after it', { tag: 'v0.1.0-rc.1', version: '0.1.0' }, 'v0.1.0'],
  ['a version the changelog leaves out', { tag: 'v0.1.1', version: '0.1.1' }, 'CHANGELOG.md'],
])('%s is refused', (_what, { tag, version }, names) => {
  expect(() => releaseNotes({ tag, version, changelog })).toThrow(names);
});

test('a section with nothing in it is refused', () => {
  const empty = '# Changelog\n\n## 0.2.0\n\n## 0.1.0\n\nFirst.\n';
  expect(() => releaseNotes({ tag: 'v0.2.0', version: '0.2.0', changelog: empty })).toThrow(
    'CHANGELOG.md',
  );
});

test('the version in package.json has its notes, with links that work outside the repository', () => {
  const { version } = packageJson;
  const notes = releaseNotes({ tag: `v${version}`, version, changelog: read('CHANGELOG.md') });
  const links = [...notes.matchAll(/\]\(([^)]*)\)/g)].map(([, address]) => address);
  expect(links.filter((address) => !address?.startsWith('https://'))).toEqual([]);
});

test('the image is built with the Node and pnpm that development uses', () => {
  const [, node, pnpm] = /node = "([^"]+)"\npnpm = "([^"]+)"/.exec(read('mise.toml')) ?? [];
  const dockerfile = read('Dockerfile');
  const bases = [...dockerfile.matchAll(/^FROM (\S+)/gm)].map(([, base]) => base);
  expect(bases).toEqual([`node:${node}-trixie-slim`, `node:${node}-trixie-slim`]);
  expect(dockerfile).toContain(`pnpm@${pnpm}\n`);
});
