import { convertSchemaToJsonSchema } from '@tanstack/ai';
import { Effect, Exit, Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import {
  approvalArgument,
  defineTool,
  maxApprovalArgumentCharacters,
  offeredTools,
  toolRegistry,
  ToolError,
} from '../src/tools.ts';

const lookup = defineTool({
  name: 'lookup_word',
  description: 'Look a word up in the glossary.',
  toolClass: 'read',
  input: Schema.Struct({ word: Schema.String }),
  run: ({ word }) => Effect.succeed({ word, found: word === 'Run' }),
  approval: ({ word }) => ({
    request: `Look up “${word}” in the glossary?`,
    approve: 'Look it up',
    deny: 'Don’t look it up',
  }),
});

const forget = defineTool({
  name: 'forget_word',
  description: 'Remove a word from the glossary.',
  toolClass: 'consequential',
  input: Schema.Struct({ word: Schema.String }),
  run: () => Effect.fail(new ToolError({ message: 'The glossary is read-only.' })),
  approval: ({ word }) => ({
    request: `Remove “${word}” from the glossary?`,
    approve: 'Remove it',
    deny: 'Keep it',
  }),
});

test('a prepared call runs the tool on arguments decoded from the JSON text the model wrote', async () => {
  const call = await Effect.runPromise(lookup.prepare('{"word":"Run"}'));

  expect(await Effect.runPromise(call.run)).toEqual({ word: 'Run', found: true });
});

test('a prepared call carries the text of its Approval, written from the real arguments', async () => {
  const call = await Effect.runPromise(forget.prepare('{"word":"Run"}'));

  expect(call.approval).toEqual({
    request: 'Remove “Run” from the glossary?',
    approve: 'Remove it',
    deny: 'Keep it',
  });
});

test('arguments that are not JSON, or do not match the input, are refused before the tool runs', async () => {
  for (const text of ['{"word":', '{"word":7}', '[]']) {
    const exit = await Effect.runPromiseExit(lookup.prepare(text));
    expect(exit).toMatchObject(Exit.fail(expect.objectContaining({ _tag: 'ToolError' })));
  }
});

test('a call with no arguments is read as an empty object', async () => {
  const anything = defineTool({
    name: 'now',
    description: 'Say the time.',
    toolClass: 'read',
    input: Schema.Struct({}),
    run: () => Effect.succeed('noon'),
    approval: () => ({ request: 'Say the time?', approve: 'Say it', deny: 'Don’t' }),
  });

  const call = await Effect.runPromise(anything.prepare(''));

  expect(await Effect.runPromise(call.run)).toBe('noon');
});

test('the registry finds a tool by name and offers each tool by name, description and JSON Schema', () => {
  const registry = toolRegistry([lookup, forget]);

  expect(registry.get('lookup_word')).toBe(lookup);
  expect(registry.get('missing')).toBeUndefined();
  expect(
    offeredTools(registry).map(({ name, description, inputSchema }) => ({
      name,
      description,
      schema: convertSchemaToJsonSchema(inputSchema),
    })),
  ).toMatchObject([
    {
      name: 'lookup_word',
      description: 'Look a word up in the glossary.',
      schema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
    },
    { name: 'forget_word' },
  ]);
});

test('the registry refuses two tools with one name, and a name a model cannot call', () => {
  expect(() => toolRegistry([lookup, lookup])).toThrow('Two tools are named lookup_word.');
  expect(() => toolRegistry([{ ...lookup, name: 'look up' }])).toThrow(
    'The tool name “look up” is not valid',
  );
});

test('a registry with no tools offers none', () => {
  expect(offeredTools(toolRegistry([]))).toEqual([]);
});

// Text the model chose must not be able to disguise what an Approval asks.
const isolate = (text: string) => `\u2068${text}\u2069`;

test('an argument for an Approval sentence loses its direction controls and is set apart as isolated text', () => {
  const overridden = 'Plan\u202e the picnic\u2066\u200f';

  expect(approvalArgument(overridden)).toBe(isolate('Plan the picnic'));
  expect(approvalArgument(' Fleet ')).toBe(isolate('Fleet'));
  expect(approvalArgument('a\u061cb\u200ec\u202ad\u2069')).toBe(isolate('abcd'));
  expect(approvalArgument('سلام')).toBe(isolate('سلام'));
});

test('an argument for an Approval sentence is cut to its bound with an ellipsis, never inside a character', () => {
  expect(approvalArgument('abcdefghij', 4)).toBe(isolate('abcd…'));
  expect(approvalArgument('abcd', 4)).toBe(isolate('abcd'));
  expect(approvalArgument('😀😀x', 1)).toBe(isolate('😀…'));
  expect(approvalArgument('a'.repeat(500))).toBe(
    isolate('a'.repeat(maxApprovalArgumentCharacters) + '…'),
  );
});

test('a line break or another control character in an argument cannot start a sentence of its own', () => {
  expect(approvalArgument('Picnic\n\nThis renames only.')).toBe(
    isolate('Picnic This renames only.'),
  );
  expect(approvalArgument('a\r\nb c d\u0085e\u0007f\tg')).toBe(isolate('a b c d e f g'));
});

test('an argument cannot close the quotation marks of the sentence around it', () => {
  expect(approvalArgument('Picnic”? Approve: “Picnic')).toBe(isolate('Picnic’? Approve: ’Picnic'));
  expect(approvalArgument('"a" „b‟ «c» ＂d＂')).toBe(isolate('’a’ ’b’ ’c’ ’d’'));
});

test('characters that show nothing are removed before the cut, so the shown part is what the argument holds', () => {
  const hidden = `picnic${'\u200b'.repeat(54)} salary`;

  expect(approvalArgument(hidden)).toBe(isolate('picnic salary'));
  expect(approvalArgument('a\u200cb\u200dc\u2060d\ufeffe\u00adf\ufe0fg')).toBe(isolate('abcdefg'));
  expect(approvalArgument('a\u3164\u3164b\u2800c\u115f\u1160d\uffa0e')).toBe(isolate('abcde'));
  expect(approvalArgument(`${'\u200b'.repeat(70)}${'x'.repeat(61)}`)).toBe(
    isolate('x'.repeat(maxApprovalArgumentCharacters) + '…'),
  );
});

test('runs of white space in an argument show as one space', () => {
  expect(approvalArgument('Plan   the \u3000picnic')).toBe(isolate('Plan the picnic'));
});

test('an argument with nothing visible in it says so', () => {
  expect(approvalArgument('\u200b\u2800 \n\u3164')).toBe(isolate('(nothing visible)'));
  expect(approvalArgument('')).toBe(isolate('(nothing visible)'));
});
