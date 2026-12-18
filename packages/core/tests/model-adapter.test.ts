import type { FetchWrapper } from '@tanstack/ai';
import { Effect, Schema, Stream } from 'effect';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { defineTool, startRun, textAdapterFor, toolRegistry } from '../src/index.ts';
import type { AgentConfig } from '../src/index.ts';
import { requestOf, scriptedCompletions } from './fixtures/chat-completions.ts';

const model = {
  provider: 'openai-compatible',
  baseURL: 'https://models.example/v1',
  model: 'test-model',
  apiKeyEnv: 'TEST_MODEL_KEY',
} as const;

const agent: AgentConfig = { name: 'Odin', instructions: 'You are Odin.', model };

// A record of arbitrary fields is an open object, which strict mode cannot
// describe, so the adapter sends this tool with `strict: false`.
const remember = defineTool({
  name: 'remember_fields',
  description: 'Remember some named fields.',
  toolClass: 'read',
  input: Schema.Struct({ fields: Schema.Record(Schema.String, Schema.String) }),
  run: ({ fields }) => Effect.succeed(fields),
  approval: () => ({ request: 'Remember these fields?', approve: 'Remember', deny: 'Don’t' }),
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('Runs that offer a tool strict mode cannot describe send it unchanged and warn about nothing', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const adapter = await Effect.runPromise(
    textAdapterFor({ model, env: { TEST_MODEL_KEY: 'test' } }),
  );
  const { wrapFetch } = scriptedCompletions([{ text: 'One.' }, { text: 'Two.' }]);
  const bodies: Array<string> = [];
  const capture: FetchWrapper = (base) => async (input, init) => {
    bodies.push(String(init?.body));
    return base(input, init);
  };

  // Each Run builds its own registry, as the server does for every Run.
  for (const runId of ['r1', 'r2']) {
    await Effect.runPromise(
      Stream.runDrain(
        startRun({
          agent,
          adapter,
          messages: [{ role: 'user', content: 'Remember this.' }],
          threadId: 't1',
          runId,
          tools: toolRegistry([remember]),
          wrapFetch: wrapFetch(capture),
        }),
      ),
    );
  }

  expect(warn).not.toHaveBeenCalled();
  expect(bodies).toHaveLength(2);
  for (const body of bodies) {
    expect(requestOf(body).tools).toEqual([
      expect.objectContaining({
        type: 'function',
        function: expect.objectContaining({ name: 'remember_fields', strict: false }),
      }),
    ]);
  }
});
