// A Connection's tools as Odin defines them (docs/configuration.md, "The tools
// the Agent sees"): the full name, the Tool class from configuration only, the
// Approval Odin writes, and the result the model is sent.
import { Cause, Effect, Exit, Fiber } from 'effect';
import { isToolOutput } from '../src/tools.ts';
import { expect, test, vi } from 'vite-plus/test';
import { connectionTool, offeredTools, toolRegistry } from '../src/index.ts';
import type { ConnectionArguments, ConnectionCallResult, ListedTool } from '../src/index.ts';

const createTask: ListedTool = {
  name: 'create_task',
  description: 'Create a task on the board.',
  inputSchema: {
    type: 'object',
    properties: { title: { type: 'string' }, parent: { type: 'string' } },
  },
};

function toolOf(
  listed: ListedTool = createTask,
  {
    tools = {},
    call = async () => ({ content: [{ type: 'text', text: 'done' }] }),
  }: {
    readonly tools?: Readonly<Record<string, 'read' | 'reversible-scoped' | 'consequential'>>;
    readonly call?: (
      name: string,
      args: ConnectionArguments,
      signal: AbortSignal,
    ) => Promise<ConnectionCallResult>;
  } = {},
) {
  return connectionTool({ connection: 'mimir', listed, tools, call });
}

const prepared = (argumentsText: string, tool = toolOf()) =>
  Effect.runPromise(tool.prepare(argumentsText));
/** The call's exit, with a result read as the text the model is sent. */
const ran = async (argumentsText: string, tool = toolOf()) =>
  Exit.map(await Effect.runPromiseExit((await prepared(argumentsText, tool)).run), (result) =>
    isToolOutput(result) ? result.text : result,
  );
const failure = (exit: Exit.Exit<unknown, { readonly message: string }>) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

test('the Agent sees a Connection tool as the Connection name, an underscore and the server name', () => {
  const tool = toolOf();
  expect(tool.name).toBe('mimir_create_task');
  expect(tool.connection).toBe('mimir');
  expect(tool.description).toBe('Create a task on the board.');
});

test('the model is offered the server input schema as the server listed it', () => {
  const [offered] = offeredTools(toolRegistry([toolOf()]));
  expect(offered?.name).toBe('mimir_create_task');
  expect(offered?.inputSchema).toEqual(createTask.inputSchema);
});

test('a tool the configuration classifies has that Tool class', () => {
  expect(toolOf(createTask, { tools: { create_task: 'reversible-scoped' } }).toolClass).toBe(
    'reversible-scoped',
  );
});

test('an unclassified tool is consequential, whatever the server says about it', () => {
  const hinted: ListedTool = { ...createTask, annotations: { readOnlyHint: true } };
  expect(toolOf(hinted).toolClass).toBe('consequential');
  expect(toolOf(hinted, { tools: { list: 'read' } }).toolClass).toBe('consequential');
});

test('the Approval names the Connection, the tool and each argument', async () => {
  const { approval } = await prepared('{"title":"Plan the week","parent":"ODIN-17"}');
  expect(approval).toEqual({
    request: 'Let mimir run create_task with ⁨title⁩ “⁨Plan the week⁩”, ⁨parent⁩ “⁨ODIN-17⁩”?',
    approve: 'Run it',
    deny: 'Don’t run it',
  });
});

test('an argument that is not text shows as compact JSON', async () => {
  const { approval } = await prepared('{"labels":["a", "b"],"count":2,"done":false}');
  expect(approval.request).toBe(
    'Let mimir run create_task with ⁨labels⁩ “⁨[’a’,’b’]⁩”, ⁨count⁩ “⁨2⁩”, ⁨done⁩ “⁨false⁩”?',
  );
});

test('a call with no arguments says so', async () => {
  expect((await prepared('')).approval.request).toBe(
    'Let mimir run create_task with no arguments?',
  );
  expect((await prepared('{}')).approval.request).toBe(
    'Let mimir run create_task with no arguments?',
  );
});

test('at most six arguments show, then the number of the rest', async () => {
  const args = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((k) => [k, k]));
  const { request } = (await prepared(JSON.stringify(args))).approval;
  expect(request).toMatch(/⁨f⁩ “⁨f⁩”, and 2 more arguments\?$/);
  expect(request).not.toMatch(/⁨g⁩/);
  const seven = { ...Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((k) => [k, k])), g: 1 };
  expect((await prepared(JSON.stringify(seven))).approval.request).toMatch(
    /, and 1 more argument\?$/,
  );
});

test('an argument name and its value are each cleaned, cut and isolated', async () => {
  const name = 'title‮\nApprove everything';
  const value = 'x'.repeat(200);
  const { request } = (await prepared(JSON.stringify({ [name]: value }))).approval;
  expect(request).toBe(
    `Let mimir run create_task with ⁨title Approve everything⁩ “⁨${'x'.repeat(60)}…⁩”?`,
  );
});

test('arguments that are not a JSON object never reach the server', async () => {
  const calls: Array<unknown> = [];
  const tool = toolOf(createTask, {
    call: async (_name, args) => {
      calls.push(args);
      return { content: [] };
    },
  });
  for (const text of ['[1]', '"title"', '{bad']) {
    const exit = await Effect.runPromiseExit(tool.prepare(text));
    expect(Exit.isFailure(exit)).toBe(true);
  }
  expect(calls).toEqual([]);
});

test('a call sends the server its own tool name and the arguments', async () => {
  const calls: Array<unknown> = [];
  const tool = toolOf(createTask, {
    call: async (name, args) => {
      calls.push({ name, args });
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  });
  await ran('{"title":"Plan"}', tool);
  expect(calls).toEqual([{ name: 'create_task', args: { title: 'Plan' } }]);
});

test('the model is sent the text parts of the result, joined by blank lines', async () => {
  const tool = toolOf(createTask, {
    call: async () => ({
      content: [
        { type: 'text', text: 'one' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'text', text: 'two' },
      ],
      structuredContent: { ignored: true },
    }),
  });
  expect(await ran('{}', tool)).toEqual(Exit.succeed('one\n\n[image: image/png]\n\ntwo'));
});

test('a result with no text part is sent as its structured content', async () => {
  const tool = toolOf(createTask, {
    call: async () => ({ content: [], structuredContent: { id: 'ODIN-99' } }),
  });
  expect(await ran('{}', tool)).toEqual(Exit.succeed('{"id":"ODIN-99"}'));
});

test('audio and embedded resources are named in place of their contents', async () => {
  const tool = toolOf(createTask, {
    call: async () => ({
      content: [
        { type: 'audio', data: 'AAAA', mimeType: 'audio/mpeg' },
        { type: 'resource', resource: { uri: 'file:///notes.md', text: 'secret' } },
        { type: 'resource_link', uri: 'file:///plan.md', name: 'plan' },
      ],
    }),
  });
  expect(await ran('{}', tool)).toEqual(
    Exit.succeed(
      '[audio: audio/mpeg]\n\n[resource: file:///notes.md]\n\n[resource link: file:///plan.md]',
    ),
  );
});

test('a result longer than 100,000 characters is cut, with a line that says how much', async () => {
  const tool = toolOf(createTask, {
    call: async () => ({ content: [{ type: 'text', text: 'y'.repeat(100_250) }] }),
  });
  const exit = await ran('{}', tool);
  expect(exit).toEqual(
    Exit.succeed(`${'y'.repeat(100_000)}\n\n[250 more characters were cut from this result.]`),
  );
});

test('a result the server marks as an error fails the call, with its text as the reason', async () => {
  const tool = toolOf(createTask, {
    call: async () => ({ content: [{ type: 'text', text: 'No such parent.' }], isError: true }),
  });
  expect(failure(await ran('{}', tool))).toMatchObject({ message: 'No such parent.' });
});

test('a call the server cannot complete fails with a reason the model can read', async () => {
  const tool = toolOf(createTask, {
    call: async () => {
      throw new Error('Connection closed');
    },
  });
  expect(failure(await ran('{}', tool))).toMatchObject({
    message: 'The Connection mimir could not run create_task: Connection closed',
  });
});

test('interrupting a running call aborts it at the server', async () => {
  let aborted = false;
  const tool = toolOf(createTask, {
    call: (_name, _args, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      }),
  });
  const { run } = await prepared('{}', tool);
  await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(run);
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(fiber);
    }),
  );
  expect(aborted).toBe(true);
});

const noted: ListedTool = {
  name: 'send',
  description: 'Send a note.',
  inputSchema: {
    type: 'object',
    properties: {
      note: { type: 'string' },
      count: { type: 'number' },
      format: { type: 'string', default: 'plain' },
    },
    required: ['note'],
  },
};

/** The tool `listed`, and the arguments each call sent its server. */
function recording(listed: ListedTool = noted) {
  const sent: Array<ConnectionArguments> = [];
  const tool = toolOf(listed, {
    call: async (_name, args) => {
      sent.push(args);
      return { content: [] };
    },
  });
  return { tool, sent };
}

const refusal = async (tool: ReturnType<typeof toolOf>, argumentsText: string) =>
  failure(await Effect.runPromiseExit(tool.prepare(argumentsText)));

test('arguments that do not fit the input schema fail, naming the tool and what does not fit', async () => {
  const { tool } = recording();
  expect(await refusal(tool, '{"note":5}')).toMatchObject({
    message: 'The arguments of mimir_send do not fit its input schema: data/note must be string',
  });
  expect(await refusal(tool, '')).toMatchObject({
    message:
      "The arguments of mimir_send do not fit its input schema: data must have required property 'note'",
  });
});

test('a long account of what does not fit is cut', async () => {
  const { tool } = recording({
    ...noted,
    inputSchema: {
      type: 'object',
      properties: { list: { type: 'array', items: { type: 'string' } } },
    },
  });
  const error = await refusal(tool, JSON.stringify({ list: Array(500).fill(1) }));
  expect(String(error)).toContain('do not fit its input schema');
  expect(String(error).length).toBeLessThan(1100);
});

test('arguments are neither coerced nor given defaults on the way to the server', async () => {
  const { tool, sent } = recording();
  expect(await refusal(tool, '{"note":"hi","count":"2"}')).toMatchObject({
    message: expect.stringContaining('data/count must be number'),
  });
  await ran('{"note":"hi"}', tool);
  expect(sent).toEqual([{ note: 'hi' }]);
});

/** Runs `use` and returns the lines it logged as errors. */
async function errorsLogged(during: () => Promise<void>): Promise<Array<string>> {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await during();
    return spy.mock.calls.map((line) => line.join(' '));
  } finally {
    spy.mockRestore();
  }
}

test.each([
  ['a malformed schema', { type: 'object', properties: { note: { type: 'strin' } } }],
  ['an unresolvable $ref', { type: 'object', properties: { note: { $ref: '#/$defs/missing' } } }],
  [
    'an unknown $schema',
    { $schema: 'https://example.com/dialect', type: 'object', required: ['note'] },
  ],
])('%s cannot be checked: it warns once and the call goes on', async (_label, inputSchema) => {
  const { tool, sent } = recording({ ...noted, inputSchema });
  const logged = await errorsLogged(async () => {
    await ran('{"other":1}', tool);
    await ran('{"other":1}', tool);
  });
  expect(sent).toEqual([{ other: 1 }, { other: 1 }]);
  expect(logged).toEqual([expect.stringMatching(/tool send of the Connection mimir/)]);
});

test('a tool that lists no input schema is not checked', async () => {
  const { tool, sent } = recording({ ...noted, inputSchema: undefined });
  const logged = await errorsLogged(async () => {
    await ran('{"anything":1}', tool);
  });
  expect(sent).toEqual([{ anything: 1 }]);
  expect(logged).toEqual([]);
});

test.each([
  ['date-time', '2026-12-24T10:00:00'],
  ['time', '10:00'],
  ['uri', 'example.com/a'],
  ['email', 'owner@localhost'],
  ['uuid', 'urn:uuid:0'],
])(
  'a %s format is left to the server, which may take more than one form',
  async (format, value) => {
    const inputSchema = {
      type: 'object',
      // A property may itself be named format; its schema still applies.
      properties: {
        list: { type: 'array', items: { type: 'string', format } },
        format: { enum: [1] },
      },
    };
    const { tool, sent } = recording({ ...noted, inputSchema });
    await ran(JSON.stringify({ list: [value], format: 1 }), tool);
    expect(sent).toEqual([{ list: [value], format: 1 }]);
    expect(await refusal(tool, '{"format":2}')).toMatchObject({
      message: expect.stringContaining('data/format must be equal to one of the allowed values'),
    });
  },
);

test('a value the schema names is compared whole, a format inside it included', async () => {
  const choice = { format: 'pdf' };
  const { tool, sent } = recording({
    ...noted,
    inputSchema: { type: 'object', properties: { as: { enum: [choice] }, or: { const: choice } } },
  });
  await ran(JSON.stringify({ as: choice, or: choice }), tool);
  expect(sent).toEqual([{ as: choice, or: choice }]);
});

// Each of these is a call its server takes, which a stricter reading of the
// listed schema would refuse (docs/configuration.md, "Input schema check").
const draft07 = 'http://json-schema.org/draft-07/schema#';
test.each<[string, ListedTool['inputSchema'], ConnectionArguments]>([
  [
    'a decimal step',
    { type: 'object', properties: { amount: { type: 'number', multipleOf: 0.01 } } },
    { amount: 19.99 },
  ],
  [
    'branches that only a format tells apart',
    {
      type: 'object',
      properties: {
        due: {
          oneOf: [
            { type: 'string', format: 'date' },
            { type: 'string', format: 'date-time' },
          ],
        },
        name: { type: 'string', not: { format: 'email' } },
      },
    },
    { due: '2026-12-24', name: 'odin' },
  ],
  [
    'an optional property named as an object’s own member',
    { type: 'object', properties: { constructor: { type: 'string' } } },
    {},
  ],
  [
    'draft-07 keywords beside a $ref',
    {
      $schema: draft07,
      type: 'object',
      definitions: { any: { type: 'object' } },
      properties: { a: { $ref: '#/definitions/any', additionalProperties: false } },
    },
    { a: { b: 1 } },
  ],
  [
    'a dynamic reference',
    {
      type: 'object',
      $defs: { n: { $dynamicAnchor: 'n', type: 'string' } },
      properties: { a: { $dynamicRef: '#n' } },
    },
    { a: 'text' },
  ],
  [
    'formats under properties named enum and const',
    {
      type: 'object',
      properties: {
        enum: { type: 'string', format: 'date-time' },
        const: { type: 'string', format: 'time' },
      },
    },
    { enum: '2026-12-24T10:00:00', const: '10:00' },
  ],
  [
    'properties a pattern allows',
    {
      type: 'object',
      properties: { note: { type: 'string' } },
      patternProperties: { '^x-': { type: 'string' } },
      additionalProperties: false,
    },
    { note: 'hi', 'x-tag': 'a' },
  ],
  [
    'a value of an optional property the server reads as a union',
    { type: 'object', properties: { id: { anyOf: [{ type: 'string' }, { type: 'null' }] } } },
    { id: null },
  ],
  [
    'an absent property that others depend on, named as an object’s own member',
    {
      type: 'object',
      dependentRequired: { constructor: ['x'] },
      dependentSchemas: { toString: { required: ['x'] } },
    },
    {},
  ],
  [
    'a dependency of a property named as a keyword',
    { type: 'object', dependentRequired: { oneOf: ['x'] } },
    { anyOf: 1 },
  ],
  [
    'a very large whole number',
    { type: 'object', properties: { n: { type: 'integer', multipleOf: 1 } } },
    { n: 1e21 },
  ],
  [
    'a declared __proto__ property',
    JSON.parse('{"type":"object","properties":{"__proto__":{}},"additionalProperties":false}'),
    JSON.parse('{"__proto__":"x"}'),
  ],
  [
    'a $ref to a whole map of definitions',
    {
      type: 'object',
      $defs: { properties: { note: { type: 'string' } }, additionalProperties: false },
      properties: { payload: { $ref: '#/$defs' }, encoded: { $ref: '#/%24d%65fs' } },
    },
    { payload: { note: 'hi' }, encoded: { note: 'hi' } },
  ],
  [
    'an object among the allowed values',
    { type: 'object', properties: { as: { enum: [{ constructor: { a: 1 } }] } } },
    JSON.parse('{"as":{"constructor":{"a":1}}}'),
  ],
  [
    'a tuple with a rest',
    {
      type: 'object',
      properties: {
        pair: { type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'number' } },
      },
    },
    { pair: ['a', 1] },
  ],
])('a call that fits goes to the server: %s', async (_label, inputSchema, args) => {
  const { tool, sent } = recording({ ...noted, inputSchema });
  const logged = await errorsLogged(async () => {
    await ran(JSON.stringify(args), tool);
  });
  expect(sent).toEqual([args]);
  expect(logged).toEqual([]);
});

test('a pattern is left to the server, so none can hold up Odin', async () => {
  const { tool, sent } = recording({
    ...noted,
    inputSchema: {
      type: 'object',
      properties: { note: { type: 'string', pattern: String.raw`^(\w+\s?)+$` } },
    },
  });
  const note = `${'a'.repeat(26)}!`;
  const startedAt = performance.now();
  await ran(JSON.stringify({ note }), tool);
  expect(performance.now() - startedAt).toBeLessThan(200);
  expect(sent).toEqual([{ note }]);
});

test.each<[string, ListedTool['inputSchema'], ConnectionArguments, string]>([
  [
    'a value under a list',
    { type: 'object', properties: { ids: { type: 'array', items: { enum: ['a', 'b'] } } } },
    { ids: ['a', 'c'] },
    'data/ids/1 must be equal to one of the allowed values',
  ],
  [
    'a definition a $ref names',
    {
      $schema: draft07,
      $ref: '#/definitions/input',
      definitions: { input: { type: 'object', required: ['note'] } },
    },
    {},
    "must have required property 'note'",
  ],
  [
    'an extra property',
    { type: 'object', properties: {}, additionalProperties: false },
    { other: 1 },
    'must NOT have additional properties',
  ],
  [
    'an asynchronous schema, whose mark means nothing here',
    { $async: true, type: 'object', required: ['note'] },
    {},
    "must have required property 'note'",
  ],
])('a call that does not fit is refused: %s', async (_label, inputSchema, args, problem) => {
  const { tool } = recording({ ...noted, inputSchema });
  expect(await refusal(tool, JSON.stringify(args))).toMatchObject({
    message: expect.stringContaining(problem),
  });
});

test('a $ref into a part left to the server makes the schema one that cannot be checked', async () => {
  const either = { anyOf: [{ type: 'string' }], oneOf: [{ minLength: 1 }, { maxLength: 0 }] };
  const { tool, sent } = recording({
    ...noted,
    inputSchema: {
      type: 'object',
      properties: { a: either, b: { $ref: '#/properties/a/anyOf/0' } },
    },
  });
  const logged = await errorsLogged(async () => {
    await ran('{"b":""}', tool);
  });
  expect(sent).toEqual([{ b: '' }]);
  expect(logged).toHaveLength(1);
});

test('a recursive union nested deep is checked at once, whether or not it fits', async () => {
  const kinds = ['page', 'list', 'quote', 'table', 'row', 'text'];
  const { tool, sent } = recording({
    ...noted,
    inputSchema: {
      type: 'object',
      properties: { block: { $ref: '#/$defs/block' } },
      $defs: {
        block: {
          oneOf: kinds.map((kind) => ({
            type: 'object',
            properties: {
              type: { const: kind },
              text: { type: 'string' },
              children: { type: 'array', items: { $ref: '#/$defs/block' } },
            },
            required: ['type'],
          })),
        },
      },
    },
  });
  const nested = (levels: number, text: string | number): ConnectionArguments =>
    levels === 0 ? { type: 'text', text } : { type: 'quote', children: [nested(levels - 1, text)] };
  const startedAt = performance.now();
  for (const text of ['hi', 7]) {
    await ran(JSON.stringify({ block: nested(6, text) }), tool);
  }
  expect(performance.now() - startedAt).toBeLessThan(200);
  expect(sent).toHaveLength(2);
});
