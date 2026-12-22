// Run by tests/server-claim.test.ts in a child process: claims the Thread
// store at argv[2], prints "claimed" or the failure's tag, and exits.
import { Effect } from 'effect';
import { claimStore } from '../../src/thread-store/server-claim.ts';

const [file] = process.argv.slice(2);
if (file === undefined) {
  throw new Error('Name the Thread store file.');
}

process.stdout.write(
  await Effect.runPromise(
    claimStore(file).pipe(
      Effect.match({ onFailure: (error) => error._tag, onSuccess: () => 'claimed' }),
    ),
  ),
);
