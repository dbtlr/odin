import { expect, test } from 'vite-plus/test';
import { contextOfRequest, requestOfContext } from '../src/thread-store/context.ts';
import type { HeldContent } from '../src/thread-store/context.ts';

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const logBytes = new TextEncoder().encode('GET /v1/models 200\n"quoted" <tag>\n');
const held: ReadonlyArray<HeldContent> = [
  { id: 'a'.repeat(64), contentType: 'image/png', bytes: pngBytes },
  { id: 'b'.repeat(64), contentType: 'text/plain; charset=utf-8', bytes: logBytes },
];
const byId = new Map(held.map((content) => [content.id, content]));

/** A Chat Completions request as the OpenAI-compatible adapter writes it. */
const request = JSON.stringify({
  model: 'test-model',
  messages: [
    { role: 'system', content: 'You are Odin. Answer briefly.' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'See these.' },
        {
          type: 'text',
          text: `<attachment name="cliproxy.log">\n${new TextDecoder().decode(logBytes)}\n</attachment>`,
        },
        {
          type: 'image_url',
          image_url: { url: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}` },
        },
      ],
    },
    { role: 'assistant', content: 'Seen.' },
  ],
  stream: true,
  stream_options: { include_usage: true },
});

test('a request becomes its instructions and each message, in order, and is reproduced byte for byte', () => {
  const context = contextOfRequest(request, held);

  expect(context.parts.map(({ kind }) => kind)).toEqual(['instructions', 'message', 'message']);
  expect(requestOfContext(context, byId)).toBe(request);
});

test('a part names attachment bytes by content id instead of carrying them', () => {
  const context = contextOfRequest(request, held);
  const stored = context.parts.map(({ segments }) => JSON.stringify(segments)).join('');

  expect(stored).not.toContain(Buffer.from(pngBytes).toString('base64'));
  expect(stored).not.toContain('GET /v1/models 200');
  expect(context.parts[1]?.segments).toContainEqual({ content: 'a'.repeat(64), as: 'base64' });
  expect(context.parts[1]?.segments).toContainEqual({ content: 'b'.repeat(64), as: 'json-text' });
});

test('the envelope keeps every field but the messages, in the order they were sent', () => {
  const context = contextOfRequest(request, held);

  expect(context.envelope).toBe(
    '{"model":"test-model","messages":[],"stream":true,"stream_options":{"include_usage":true}}',
  );
});

test.each([
  ['a body that is not JSON', 'not json'],
  ['a body with no messages', '{"model":"m","input":"Hello?"}'],
  ['JSON that is not written as JSON.stringify writes it', '{ "model": "m", "messages": [] }'],
])('%s is kept whole as one part', (_name, body) => {
  const context = contextOfRequest(body, []);

  expect(context.envelope).toBeNull();
  expect(context.parts.map(({ kind }) => kind)).toEqual(['request']);
  expect(requestOfContext(context, byId)).toBe(body);
});

/** A request that offers two tools and carries a tool call and its result. */
const toolRequest = JSON.stringify({
  model: 'test-model',
  messages: [
    { role: 'system', content: 'You are Odin.' },
    { role: 'user', content: 'Look it up.' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call-1',
          type: 'function',
          function: { name: 'lookup_word', arguments: '{"word":"Run"}' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call-1', content: '{"found":true}' },
  ],
  tools: [
    {
      type: 'function',
      function: { name: 'lookup_word', description: 'Look a word up.', parameters: {} },
    },
    { type: 'function', function: { name: 'now', description: 'Say the time.', parameters: {} } },
  ],
  stream: true,
});

test('each tool offered is a part of its own, after the messages, and the request is reproduced byte for byte', () => {
  const context = contextOfRequest(toolRequest, []);

  expect(context.parts.map(({ kind }) => kind)).toEqual([
    'instructions',
    'message',
    'message',
    'message',
    'tool',
    'tool',
  ]);
  expect(context.envelope).toBe('{"model":"test-model","messages":[],"tools":[],"stream":true}');
  expect(context.parameters).toBe('{"stream":true}');
  expect(requestOfContext(context, byId)).toBe(toolRequest);
});
