import { Effect } from 'effect';
import type { Command } from '../../src/thread-store/decider.ts';
import { ThreadStore } from '../../src/thread-store/store.ts';
import { modelSelection } from './store-commands.ts';

type Compact = Extract<Command, { _tag: 'CompactThread' }>;

/** A Model call that writes a working brief on Thread t1 before the Run's first reply. */
export function compactionCall(command: Compact) {
  return {
    start: {
      id: command.modelCallId,
      runId: command.runId,
      threadId: 't1',
      step: 1,
      purpose: 'compaction',
      ...modelSelection,
      startedAt: '2026-12-17T12:00:00Z',
    },
    end: {
      id: command.modelCallId,
      endedAt: '2026-12-17T12:00:01Z',
      outcome: 'finished',
      firstChunkMs: 40,
      usage: null,
      finishReason: 'stop',
      error: null,
      response: [{ messageId: 'm1', text: command.summary }],
    },
  } as const;
}

export function compactThread(command: Compact) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const { start, end } = compactionCall(command);
    yield* store.startModelCall(start);
    return yield* store.endModelCall(end, [command]);
  });
}
