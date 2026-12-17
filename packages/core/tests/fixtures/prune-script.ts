// A bounded, deterministic cleanup script, as a Schedule's fixed action runs
// it: it removes only the files in one directory whose names start with
// `old-`, and prints how many it removed. It never looks anywhere else.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const [directory] = process.argv.slice(2);
if (directory === undefined) {
  throw new Error('Name the directory to prune.');
}
const removed = readdirSync(directory).filter((name) => name.startsWith('old-'));
for (const name of removed) {
  rmSync(join(directory, name));
}
process.stdout.write(String(removed.length));
