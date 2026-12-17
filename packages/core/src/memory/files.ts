import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Effect, Semaphore } from 'effect';
import { ToolError } from '../tools.ts';

export const hash = (text: string) => createHash('sha256').update(text).digest('hex');
// The server is the sole writer. Keep the revision check and replacement together across Threads.
export const edits = Semaphore.makeUnsafe(1);

export function agentDirectory(file: string, agentId: string) {
  const root = file + '.memory';
  const home = join(root, hash(agentId));
  async function available(create = false, ...extra: Array<string>) {
    for (const path of [root, home, ...extra]) {
      if (!(await exists(path, true))) {
        if (!create) {
          return false;
        }
        await mkdir(path, { mode: 0o700, recursive: true });
      }
    }
    return true;
  }
  return { home, available };
}

export function io<A>(action: () => Promise<A>) {
  return Effect.tryPromise({
    try: action,
    catch: (cause) =>
      new ToolError({
        message:
          cause instanceof ToolError
            ? cause.message
            : 'Cannot access memory. Check the memory directory and file permissions.',
      }),
  });
}

export async function exists(path: string, directory = false) {
  try {
    const stat = await lstat(path);
    if (directory ? stat.isDirectory() : stat.isFile()) {
      return true;
    }
    throw new ToolError({ message: 'Expected a regular memory file or directory.' });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

export async function replace(path: string, text: string) {
  const temporary = path + '.' + randomUUID();
  await writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
  await rename(temporary, path);
}
