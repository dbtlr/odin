import { once } from 'node:events';
import { createServer } from 'node:http';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { Effect, Stream } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import { startRun } from '../src/run.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, openTurn, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();

const chunk = (delta: { role?: string; content?: string }, finish: string | null) =>
  `data: ${JSON.stringify({
    id: 'c',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;

// The model client sends a request again after a 429, a 5xx or a dropped
// connection. Each attempt passes through the fetch that records the Context.
test('a request the model client sends again records one Context and still gets its reply', async () => {
  let requests = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      requests += 1;
      if (requests === 1) {
        response.writeHead(429, { 'retry-after-ms': '10', 'content-type': 'application/json' });
        response.end('{"error":{"message":"slow down"}}');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(chunk({ role: 'assistant', content: 'Hi.' }, null));
      response.write(chunk({}, 'stop'));
      response.end('data: [DONE]\n\n');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const adapter = openaiCompatibleText('test-model', {
    baseURL: `http://127.0.0.1:${port}/v1`,
    apiKey: 'k',
    api: 'chat-completions',
  });

  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* recordRun({
        runId: 'r1',
        threadId: 't1',
        model: { provider: 'Default', model: 'test-model' },
        chunks: (wrapFetch) =>
          startRun({
            agent,
            adapter,
            messages: [{ role: 'user', content: 'Hello?' }],
            threadId: 't1',
            runId: 'r1',
            wrapFetch,
          }),
      }).pipe(Stream.runDrain, Effect.exit);
      const sql = yield* SqlClient.SqlClient;
      return {
        run: yield* store.run('r1'),
        calls: yield* sql`SELECT outcome, error FROM model_calls`,
        contexts: yield* sql`SELECT model_call_id FROM contexts`,
        replies: (yield* store.threadMessages('t1')).map(({ text }) => text),
      };
    }),
  );
  server.close();

  expect(requests).toBe(2);
  expect(result.run).toMatchObject({ value: { status: 'completed' } });
  expect(result.calls).toEqual([{ outcome: 'finished', error: null }]);
  expect(result.contexts).toHaveLength(1);
  expect(result.replies).toEqual(['Hello?', 'Hi.']);
});
