import { readFileSync } from 'node:fs';
import packageJson from '../package.json' with { type: 'json' };

interface Release {
  /** The Git tag, such as `v0.1.0`. */
  readonly tag: string;
  /** The version in apps/odin/package.json, which every Run records. */
  readonly version: string;
  readonly changelog: string;
}

/**
 * The notes of a release: its section of the changelog. Throws for a tag that
 * is not the version's, and for a version without a section (docs/releasing.md).
 */
export function releaseNotes({ tag, version, changelog }: Release): string {
  if (tag !== `v${version}`) {
    throw new Error(
      `The tag ${tag} is not v${version}, the version in apps/odin/package.json, so nothing is published.`,
    );
  }
  const [, ...sections] = changelog.split(/^## (?=\d+\.\d+\.\d+)/m);
  const section = sections.find((each) => each.startsWith(`${version}\n`));
  const notes = section?.slice(version.length).trim() ?? '';
  if (notes === '') {
    throw new Error(`CHANGELOG.md says nothing about ${version}, so nothing is published.`);
  }
  return `${notes}\n`;
}

// `node apps/odin/release/notes.ts v0.1.0` prints the notes.
if (import.meta.main) {
  const changelog = readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8');
  const [, , tag = ''] = process.argv;
  process.stdout.write(releaseNotes({ tag, version: packageJson.version, changelog }));
}
