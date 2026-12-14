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
import { cutOffTwiceReason, toolCallCutOff } from '../src/thread-store/decider.ts';
import { threadModelMessages } from '../src/thread-store/model-messages.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import { recoverRuns } from '../src/thread-store/recovery.ts';
import { ThreadStore, threadStoreLayer } from '../src/thread-store/store.ts';
import { toolRegistry } from '../src/tools.ts';
import { agent, inForce, modelSelection, openTurn, owner } from './fixtures.ts';
import { requestOf, scriptedCompletions } from './fixtures/chat-completions.ts';
import { lookupWord, sendNote } from './fixtures/test-tools.ts';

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

/**
 * Starts Run r1 on Thread t1 in a child process and kills it with SIGKILL at
 * `point`: while the reply streams, by default (see fixtures/run-until-killed.ts).
 */
async function killMidRun(
  point: 'reply' | 'read-tool' | 'write-tool' | 'after-result' = 'reply',
): Promise<void> {
  const child = spawn(process.execPath, [childScript, file, point], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

/** Streams a finished reply for Run r1 from a fake model through recordRun, as step 1. */
const answer = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const model = fakeText();
  model.setResponses([{ text: 'Hello from Odin.' }]);
  const history = yield* store.contextMessages('t1');
  yield* recordRun({
    runId: 'r1',
    threadId: 't1',
    model: modelSelection,
    chunks: (wrapFetch) =>
      startRun({
        agent,
        adapter: model,
        messages: history.map(({ role, text }) => ({ role, content: text })),
        threadId: 't1',
        runId: 'r1',
        wrapFetch,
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

const recover = (liveOutputId: string, ownRuns: ReadonlySet<string> = new Set()) =>
  recoverRuns({ agent, inForce, newLiveOutputId: () => liveOutputId, ownRuns });

/** Records Run r1's reply as its first step, as a server stopped before Run completed leaves it. */
const recordReplyStep = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const at = '2026-12-14T10:00:00.000Z';
  yield* store.startModelCall({
    id: 'c1',
    runId: 'r1',
    threadId: 't1',
    step: 1,
    purpose: 'reply',
    ...modelSelection,
    startedAt: at,
  });
  yield* store.endModelCall(
    {
      id: 'c1',
      endedAt: at,
      outcome: 'finished',
      firstChunkMs: 5,
      usage: null,
      finishReason: 'stop',
      error: null,
      response: [{ messageId: 'm1', text: 'Hello from Odin.' }],
    },
    [
      {
        _tag: 'RecordAssistantMessage',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: 'Hello from Odin.',
      },
    ],
  );
});

test('a Run cut off by a killed process continues under its own id with a new live output, and answers its Input', async () => {
  await killMidRun();

  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const continued = yield* recover('o2');
      const afterRecovery = yield* conversation;
      const cutOffCalls = yield* store.modelCalls('r1');
      yield* answer;
      const afterContinuing = yield* conversation;
      const log = (yield* store.events).map(({ event }) => event);
      return {
        continued,
        afterRecovery,
        cutOffCalls,
        afterContinuing,
        log,
        r1: yield* runStatus('r1'),
      };
    }),
  );

  expect(result.continued).toEqual([
    {
      run: {
        id: 'r1',
        threadId: 't1',
        inputId: 'i1',
        status: 'running',
        liveOutput: 'o2',
        lastStep: 0,
        lastReplyStep: 0,
        continuedAtStep: 0,
      },
      step: 0,
    },
  ]);
  expect(result.log).toContainEqual({
    _tag: 'RunContinued',
    threadId: 't1',
    runId: 'r1',
    step: 0,
    liveOutputId: 'o2',
    inForce,
  });
  expect(result.log.filter(({ _tag }) => _tag === 'RunStarted')).toHaveLength(1);
  // The cut-off Model call keeps its record, with no end; the reply in flight is not stored.
  expect(result.cutOffCalls).toMatchObject([{ step: 1, endedAt: null, outcome: null }]);
  expect(result.afterRecovery).toEqual([{ role: 'user', text: 'Hello?' }]);
  expect(result.afterContinuing).toEqual([
    { role: 'user', text: 'Hello?' },
    { role: 'assistant', text: 'Hello from Odin.' },
  ]);
  expect(result.r1).toEqual(Option.some('completed'));
});

test('a Run whose reply was recorded before the server stopped completes at the next start, with nothing to continue', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* recordReplyStep;
      const continued = yield* recover('o2');
      return {
        continued,
        r1: yield* runStatus('r1'),
        messages: yield* conversation,
        calls: yield* store.modelCalls('r1'),
      };
    }),
  );

  expect(result.continued).toEqual([]);
  expect(result.r1).toEqual(Option.some('completed'));
  expect(result.messages).toEqual([
    { role: 'user', text: 'Hello?' },
    { role: 'assistant', text: 'Hello from Odin.' },
  ]);
  expect(result.calls).toHaveLength(1);
});

test('a Run cut off twice at the same step is failed, and its Thread takes the next message', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* recover('o2');
      // The continuation is cut off as well, before it records a step.
      const continued = yield* recover('o3');
      const log = (yield* store.events).map(({ event }) => event);
      yield* store.executeAll([
        {
          _tag: 'ReceiveInput',
          threadId: 't1',
          inputId: 'i2',
          principal: { kind: 'owner' },
          input: { kind: 'chat', text: 'And now?' },
        },
        { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
      ]);
      return { continued, log, r2: yield* runStatus('r2') };
    }),
  );

  expect(result.continued).toEqual([]);
  expect(result.log.at(-1)).toEqual({
    _tag: 'RunFailed',
    threadId: 't1',
    runId: 'r1',
    reason: cutOffTwiceReason,
  });
  expect(result.r2).toEqual(Option.some('running'));
});

test('recovery leaves the Runs that its own process started alone', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      const continued = yield* recover('o2', new Set(['r1']));
      return { continued, r1: yield* runStatus('r1') };
    }),
  );

  expect(result.continued).toEqual([]);
  expect(result.r1).toEqual(Option.some('running'));
});

test('recovery records the configured Agent before it continues a Run', async () => {
  const changed = { ...agent, instructions: 'You are Odin. Answer in full.' };
  const log = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* recoverRuns({
        agent: changed,
        inForce,
        newLiveOutputId: () => 'o2',
        ownRuns: new Set(),
      });
      return (yield* store.events).map(({ event }) => event._tag);
    }),
  );

  expect(log.slice(-2)).toEqual(['AgentConfigured', 'RunContinued']);
});

test('opening the store does not settle a running Run', async () => {
  await killMidRun();

  const r1 = await withStore(runStatus('r1'));

  expect(r1).toEqual(Option.some('running'));
});

/**
 * Recovers the Runs a killed process left, then continues Run r1 as the
 * server would, from the step after its last recorded one, with both test
 * tools registered and the model answering "Done.". Reports what each tool
 * ran, the log, the continued Model call's request, and the Run's status.
 */
const recoverAndContinue = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const [continued] = yield* recover('o2');
  const ran: Array<string> = [];
  const tools = toolRegistry([
    lookupWord((word) =>
      Effect.sync(() => {
        ran.push(`lookup_word ${word}`);
        return { word, found: true };
      }),
    ),
    sendNote((note) =>
      Effect.sync(() => {
        ran.push(`send_note ${note}`);
        return { sent: true };
      }),
    ),
  ]);
  const model = scriptedCompletions([{ text: 'Done.' }]);
  yield* recordRun({
    runId: 'r1',
    threadId: 't1',
    step: (continued?.step ?? 0) + 1,
    model: modelSelection,
    tools,
    chunks: (wrapFetch) =>
      Stream.unwrap(
        Effect.map(threadModelMessages('t1'), (messages) =>
          startRun({
            agent,
            adapter: model.adapter,
            messages,
            threadId: 't1',
            runId: 'r1',
            tools,
            wrapFetch: model.wrapFetch(wrapFetch),
          }),
        ),
      ),
  }).pipe(Stream.runDrain);
  const calls = yield* store.modelCalls('r1');
  const lastRequest = yield* store.contextRequest(calls.at(-1)!.id);
  return {
    continued,
    ran,
    log: (yield* store.events).map(({ event }) => event),
    lastRequest: requestOf(Option.getOrThrow(lastRequest)),
    r1: yield* runStatus('r1'),
  };
});

/** The tool call steps of a log: each reply's tool calls, each start, and each result. */
const toolSteps = (log: ReadonlyArray<{ readonly _tag: string }>) =>
  log.flatMap((event) =>
    event._tag === 'ToolCallStarted' || event._tag === 'ToolCallEnded' ? [event] : [],
  );

test('after a restart, a tool call with a recorded result is not run again, and the Run goes on from the next Model call', async () => {
  await killMidRun('after-result');

  const result = await withStore(recoverAndContinue);

  expect(result.continued).toMatchObject({ step: 3 });
  expect(result.ran).toEqual([]);
  expect(toolSteps(result.log)).toMatchObject([
    {
      _tag: 'ToolCallStarted',
      step: 2,
      toolCallId: 'odin-call-1',
      toolClass: 'read',
      principal: owner,
    },
    { _tag: 'ToolCallEnded', step: 3, toolCallId: 'odin-call-1', outcome: 'returned' },
  ]);
  expect(result.lastRequest.messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'odin-call-1',
    content: '{"word":"Run","found":true}',
  });
  expect(result.log.at(-2)).toMatchObject({
    _tag: 'AssistantMessageRecorded',
    step: 4,
    text: 'Done.',
  });
  expect(result.r1).toEqual(Option.some('completed'));
});

test('after a restart, a read that was cut off runs again, with no second start', async () => {
  await killMidRun('read-tool');

  const result = await withStore(recoverAndContinue);

  expect(result.continued).toMatchObject({ step: 2 });
  expect(result.ran).toEqual(['lookup_word Run']);
  expect(toolSteps(result.log)).toMatchObject([
    { _tag: 'ToolCallStarted', step: 2, toolCallId: 'odin-call-1', toolClass: 'read' },
    { _tag: 'ToolCallEnded', step: 3, toolCallId: 'odin-call-1', outcome: 'returned' },
  ]);
  expect(result.r1).toEqual(Option.some('completed'));
});

test('after a restart, a call that is not a read and was cut off is recorded as cut off, the model is told, and nothing runs it again', async () => {
  await killMidRun('write-tool');

  const result = await withStore(recoverAndContinue);

  expect(result.continued).toMatchObject({ step: 3 });
  expect(result.ran).toEqual([]);
  expect(toolSteps(result.log)).toEqual([
    expect.objectContaining({
      _tag: 'ToolCallStarted',
      step: 2,
      toolClass: 'consequential',
      principal: owner,
    }),
    {
      _tag: 'ToolCallEnded',
      threadId: 't1',
      runId: 'r1',
      step: 3,
      toolCallId: 'odin-call-1',
      outcome: 'cut-off',
      content: toolCallCutOff.restart,
      durationMs: null,
    },
  ]);
  // Recovery records the cut-off call in the transaction that continues the Run.
  expect(result.log.findIndex(({ _tag }) => _tag === 'RunContinued')).toBe(
    result.log.findIndex(({ _tag }) => _tag === 'ToolCallEnded') + 1,
  );
  expect(result.lastRequest.messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'odin-call-1',
    content: toolCallCutOff.restart,
  });
  expect(result.r1).toEqual(Option.some('completed'));
});
