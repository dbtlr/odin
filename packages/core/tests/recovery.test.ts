import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeText } from '@tanstack/ai/testing';
import { Effect, Option, Stream } from 'effect';
import type { SqlClient } from 'effect/sql';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { startRun } from '../src/run.ts';
import { retryStoppedReason, serverStoppedReason } from '../src/thread-store/decider.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import { recoverRuns } from '../src/thread-store/recovery.ts';
import { ThreadStore, threadStoreLayer } from '../src/thread-store/store.ts';
import { agent, openTurn } from './fixtures.ts';

const childScript = fileURLToPath(new URL('fixtures/run-until-killed.ts', import.meta.url));

let directory = '';
let file = '';
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'odin-recovery-'));
  file = join(directory, 'odin.db');
});
afterEach(() => {
  rmSync(directory, { recursive: true });
});

/** Opens the store on this test's file, runs `program`, and closes the store. */
function withStore<A, E>(program: Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>) {
  return Effect.runPromise(program.pipe(Effect.provide(threadStoreLayer({ file }))));
}

/** Starts Run r1 on Thread t1 in a child process and kills it with SIGKILL while the reply streams. */
async function killMidRun(): Promise<void> {
  const child = spawn(process.execPath, [childScript, file], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (data: Buffer) => {
    stderr += data.toString();
  });
  const exited = new Promise<NodeJS.Signals | null>((resolve) => {
    child.on('exit', (_code, signal) => resolve(signal));
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (data: Buffer) => {
      if (data.toString().includes('streaming')) {
        resolve();
      }
    });
    child.on('exit', () => reject(new Error(`The child exited before streaming: ${stderr}`)));
  });
  child.kill('SIGKILL');
  expect(await exited).toBe('SIGKILL');
}

/** Streams a finished reply for `runId` from a fake model through recordRun. */
const answer = (runId: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const model = fakeText();
    model.setResponses([{ text: 'Hello from Odin.' }]);
    const history = yield* store.threadMessages('t1');
    yield* recordRun({
      runId,
      chunks: startRun({
        agent,
        adapter: model,
        messages: history.map(({ role, text }) => ({ role, content: text })),
        threadId: 't1',
        runId,
      }),
    }).pipe(Stream.runDrain);
  });

const conversation = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const messages = yield* store.threadMessages('t1');
  return messages.map(({ role, text }) => ({ role, text }));
});

const runStatus = (runId: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return Option.map(yield* store.run(runId), (run) => run.status);
  });

test('a Run cut off by a killed process is failed at the next start, and its retry answers the Input', async () => {
  await killMidRun();

  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const retries = yield* recoverRuns({ agent, newRunId: () => 'r2', ownRuns: new Set() });
      const afterRecovery = yield* conversation;
      yield* answer('r2');
      const afterRetry = yield* conversation;
      // The Thread takes a new message once the retry has ended.
      yield* store.executeAll([
        {
          _tag: 'ReceiveInput',
          threadId: 't1',
          inputId: 'i2',
          principal: { kind: 'owner' },
          input: { kind: 'chat', text: 'And now?' },
        },
        { _tag: 'StartRun', threadId: 't1', runId: 'r3', inputId: 'i2' },
      ]);
      const log = (yield* store.events).map(({ event }) => event);
      return { retries, afterRecovery, afterRetry, log, r2: yield* runStatus('r2') };
    }),
  );

  expect(result.retries).toEqual([{ id: 'r2', threadId: 't1', inputId: 'i1', status: 'running' }]);
  expect(result.log).toContainEqual({
    _tag: 'RunFailed',
    threadId: 't1',
    runId: 'r1',
    reason: serverStoppedReason,
  });
  expect(result.log).toContainEqual({
    _tag: 'RunStarted',
    threadId: 't1',
    runId: 'r2',
    inputId: 'i1',
  });
  // The Input is kept, and the cut-off reply is not stored.
  expect(result.afterRecovery).toEqual([{ role: 'user', text: 'Hello?' }]);
  expect(result.afterRetry).toEqual([
    { role: 'user', text: 'Hello?' },
    { role: 'assistant', text: 'Hello from Odin.' },
  ]);
  expect(result.r2).toEqual(Option.some('completed'));
});

test('a retry that is cut off too is only failed, and its Thread takes the next message', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* recoverRuns({ agent, newRunId: () => 'r2', ownRuns: new Set() });
      // r2 is cut off as well: the next start recovers it.
      const retries = yield* recoverRuns({ agent, newRunId: () => 'r3', ownRuns: new Set() });
      const log = (yield* store.events).map(({ event }) => event);
      return { retries, log, running: yield* store.runningRun('t1'), r3: yield* store.run('r3') };
    }),
  );

  expect(result.retries).toEqual([]);
  expect(result.log.at(-1)).toEqual({
    _tag: 'RunFailed',
    threadId: 't1',
    runId: 'r2',
    reason: retryStoppedReason,
  });
  expect(result.running).toEqual(Option.none());
  expect(result.r3).toEqual(Option.none());
});

test('recovery leaves the Runs that its own process started alone', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      const retries = yield* recoverRuns({ agent, newRunId: () => 'r2', ownRuns: new Set(['r1']) });
      return { retries, r1: yield* runStatus('r1') };
    }),
  );

  expect(result.retries).toEqual([]);
  expect(result.r1).toEqual(Option.some('running'));
});

test('recovery records the configured Agent before its retries', async () => {
  const changed = { ...agent, instructions: 'You are Odin. Answer in full.' };
  const log = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* recoverRuns({ agent: changed, newRunId: () => 'r2', ownRuns: new Set() });
      return (yield* store.events).map(({ event }) => event._tag);
    }),
  );

  expect(log.slice(-3)).toEqual(['AgentConfigured', 'RunFailed', 'RunStarted']);
});

test('opening the store does not settle a running Run', async () => {
  await killMidRun();

  const r1 = await withStore(runStatus('r1'));

  expect(r1).toEqual(Option.some('running'));
});
