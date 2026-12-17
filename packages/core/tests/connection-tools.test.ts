// A Connection's tools as Odin defines them (docs/configuration.md, "The tools
// the Agent sees"): the full name, the Tool class from configuration only, the
// Approval Odin writes, and the result the model is sent.
import { Cause, Effect, Exit, Fiber } from 'effect';
import { isToolOutput } from '../src/tools.ts';
import { expect, test } from 'vite-plus/test';
import { connectionTool, offeredTools, toolRegistry } from '../src/index.ts';
import type { ConnectionArguments, ConnectionCallResult, ListedTool } from '../src/index.ts';

const createTask: ListedTool = {
  name: 'create_task',
  description: 'Create a task on the board.',
  inputSchema: {
    type: 'object',
    properties: { title: { type: 'string' }, parent: { type: 'string' } },
    required: ['title'],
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
