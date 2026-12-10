import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import type { SqlClient } from 'effect/sql';
import { afterEach, beforeEach } from 'vite-plus/test';
import type { AgentRecord, Command } from '../src/thread-store/decider.ts';
import { threadStoreLayer } from '../src/thread-store/store.ts';
import type { ThreadStore } from '../src/thread-store/store.ts';

export const agent: AgentRecord = {
  name: 'Odin',
  instructions: 'You are Odin. Answer briefly.',
  model: {
    provider: 'openai-compatible',
    baseURL: 'https://models.example/v1',
    model: 'test-model',
    apiKeyEnv: 'TEST_KEY',
  },
};

export const owner = { kind: 'owner' } as const;

/** The commands of one chat turn on Thread t1 that starts Run r1. */
export const openTurn: ReadonlyArray<Command> = [
  { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' },
  {
    _tag: 'ReceiveInput',
    threadId: 't1',
    inputId: 'i1',
    principal: owner,
    input: { kind: 'chat', text: 'Hello?' },
  },
  { _tag: 'StartRun', threadId: 't1', runId: 'r1', inputId: 'i1' },
];

/**
 * Gives each test of the calling file its own Thread store file, and returns a
 * function that opens the store on it, runs a program, and closes the store.
 */
export function tempStoreRunner(): <A, E>(
  program: Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>,
) => Promise<A> {
  let directory = '';
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'odin-thread-store-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true });
  });
  return (program) =>
    Effect.runPromise(
      program.pipe(Effect.provide(threadStoreLayer({ file: join(directory, 'odin.db') }))),
    );
}
