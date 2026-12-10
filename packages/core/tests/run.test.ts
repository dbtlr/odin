import type { StreamChunk, TextOptions } from '@tanstack/ai';
import { fakeText } from '@tanstack/ai/testing';
import { Effect, Stream } from 'effect';
import { expect, test } from 'vite-plus/test';
import { startRun } from '../src/index.ts';
import type { AgentConfig } from '../src/index.ts';

const agent: AgentConfig = {
  name: 'Odin',
  instructions: 'You are Odin. Answer briefly.',
  model: {
    provider: 'openai-compatible',
    baseURL: 'https://models.example/v1',
    model: 'test-model',
    apiKeyEnv: 'TEST_KEY',
  },
};

function replyText(chunks: ReadonlyArray<StreamChunk>): string {
  return chunks
    .flatMap((chunk) => (chunk.type === 'TEXT_MESSAGE_CONTENT' ? [chunk.delta] : []))
    .join('');
}

test('a Run sends the Agent instructions and streams the model reply', async () => {
  const requests: Array<TextOptions> = [];
  const model = fakeText();
  model.setResponses([
    ({ request }) => {
      requests.push(request);
      return { text: 'Hello from Odin.' };
    },
  ]);

  const chunks = await Effect.runPromise(
    Stream.runCollect(
      startRun({
        agent,
        adapter: model,
        messages: [{ role: 'user', content: 'Hello?' }],
        threadId: 'thread-1',
        runId: 'run-1',
      }),
    ),
  );

  expect(requests).toHaveLength(1);
  expect(requests[0]?.systemPrompts).toEqual([agent.instructions]);
  expect(requests[0]?.messages).toEqual([{ role: 'user', content: 'Hello?' }]);
  expect(replyText(chunks)).toBe('Hello from Odin.');
  expect(chunks.at(-1)?.type).toBe('RUN_FINISHED');
});

test('a model failure ends the Run with an error chunk', async () => {
  const model = fakeText();
  model.setResponses([{ error: 'model unavailable' }]);

  const chunks = await Effect.runPromise(
    Stream.runCollect(
      startRun({
        agent,
        adapter: model,
        messages: [{ role: 'user', content: 'Hello?' }],
        threadId: 'thread-1',
        runId: 'run-1',
      }),
    ),
  );

  expect(chunks.at(-1)).toMatchObject({ type: 'RUN_ERROR', message: 'model unavailable' });
});
