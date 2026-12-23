import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasRequestEntry, ThreadStore, threadStoreLayer } from '@odin/core';
import type { OdinConfig } from '@odin/core';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { openMemory } from '../src/server/memory.ts';
import { odinTools } from '../src/server/odin-tools.ts';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-built-in-tools-'));
});
afterEach(() => rm(directory, { recursive: true }));

/** The names of the tools Odin defines, as the server assembles them with the memory provider `memory`. */
function builtInTools(memory: NonNullable<OdinConfig['memory']>): Promise<ReadonlyArray<string>> {
  const file = join(directory, 'odin.db');
  const config: OdinConfig = {
    agent: {
      name: 'Odin',
      instructions: 'Be brief.',
      model: {
        provider: 'openai-compatible',
        baseURL: 'http://127.0.0.1:9/v1',
        model: 'test-model',
        apiKeyEnv: 'EXAMPLE_KEY',
      },
    },
    memory,
  };
  return Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const provider = yield* openMemory(config, file, store, 'odin');
      const own = odinTools({
        store,
        agentName: 'Odin',
        displayName: 'Odin',
        threadId: 't1',
        runId: 'r1',
        catalog: Effect.succeed([]),
      });
      return [...own, ...provider.tools].map((tool) => tool.name);
    }).pipe(Effect.scoped, Effect.provide(threadStoreLayer({ file }))),
  );
}

// A tool with no entry would keep a request that hides an argument, and the
// owner would approve the call without seeing it.
test.each([
  ['Markdown', 'save_memory', {}],
  [
    'Hindsight',
    'hindsight_retain',
    { provider: 'hindsight', baseURL: 'http://127.0.0.1:9', bank: 'odin' },
  ],
])(
  'every tool Odin defines says which arguments its Approval must show, with %s memory',
  async (_provider, memoryTool, memory) => {
    const names = await builtInTools(memory);
    expect(names).toContain(memoryTool);
    expect(names.filter((name) => !hasRequestEntry(name))).toEqual([]);
  },
);
