import { Effect } from 'effect';
import { expect, test } from 'vite-plus/test';
import { leftOut } from '../src/complete-arguments.ts';
import { connectionTool } from '../src/connections/tools.ts';
import { approvalArgument as shown } from '../src/tools.ts';

const mail = connectionTool({
  connection: 'mail',
  listed: { name: 'send_message', description: '', inputSchema: undefined },
  tools: {},
  call: () => Promise.reject(new Error('never called')),
});

/** The question a Connection call's Approval asks, from the sentence its tool really writes. */
async function mailQuestion(args: unknown) {
  const argumentsText = JSON.stringify(args);
  const { approval } = await Effect.runPromise(mail.prepare(argumentsText));
  return leftOut({ toolName: mail.name, request: approval.request, argumentsText });
}

const asks = 'Let mail run send_message?';

test('a Connection request that shows every argument leaves nothing out', async () => {
  expect(await mailQuestion({})).toBeUndefined();
  expect(await mailQuestion({ to: 'sam@example.com', urgent: true, copies: 2 })).toBeUndefined();
});

test.each([
  ['a seventh argument', { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, bcc: 'everyone@example.com' }],
  [
    'a seventh argument whose name and value the first six also show',
    {
      project: 'odin',
      status: 'open',
      field: 'bcc',
      from: 'low',
      to: 'high',
      limit: 5,
      bcc: 'high',
    },
  ],
  ['a long value', { body: 'x'.repeat(61) }],
  ['nested data', { options: { attachments: ['plan.pdf'] } }],
  ['a line break shown as a space', { body: 'Pay Bob\nand Eve' }],
  ['a direction override', { file: 'plan\u202efdp.sh' }],
  ['a surrogate without its pair', { name: 'ok\ud800' }],
  ['an invisible character in a name', { to: 'sam@example.com', 'to\u200b': 'eve@example.com' }],
  ['empty text', { subject: '' }],
])('a Connection request leaves something out for %s', async (_case, args) => {
  expect(await mailQuestion(args)).toBe(asks);
});

test('a Connection request leaves out a value nested deeper than JSON can be written', () => {
  const deep = 100_000;
  expect(
    leftOut({
      toolName: mail.name,
      request: `Let mail run send_message with ${shown('filter')} “${shown('['.repeat(deep))}”?`,
      argumentsText: `{"filter":${'['.repeat(deep)}${']'.repeat(deep)}}`,
    }),
  ).toBe(asks);
});

const builtIn = (toolName: string, request: string, args: unknown) =>
  leftOut({ toolName, request, argumentsText: JSON.stringify(args) });
const long = 'Fleet restart plan for valhalla, asgard and midgard, Saturday 07:00';

test('saving a memory note always leaves the note out', () => {
  expect(
    builtIn(
      'save_memory',
      `Save the shared memory note ${shown('deploy')} and update the profile?`,
      {
        id: 'deploy',
        when: 'Before deploying',
        text: 'Run migrations first.',
        profile: 'Careful.',
      },
    ),
  ).toBe('Save this shared memory note and update the profile?');
});

test('saving a memory note leaves the note out when its id reads the same', () => {
  expect(
    builtIn('save_memory', `Save the shared memory note ${shown('hello')}?`, {
      id: 'hello',
      when: 'hello',
      text: 'hello',
    }),
  ).toBe('Save this shared memory note?');
});

test('a question keeps what the request says beyond the arguments', () => {
  expect(
    builtIn(
      'rename_thread',
      `Rename this Thread to “${shown(long)}”? You titled it “${shown('Restart valhalla')}”.`,
      { title: long },
    ),
  ).toBe(`Rename this Thread? You titled it “${shown('Restart valhalla')}”.`);
  const other = `Move “${shown('Fleet restart')}” (Thread ${shown('8463ed93-1234', 8)})`;
  expect(
    builtIn('move_thread', `${other} to ${shown(long)}? You filed it under ${shown('Home')}.`, {
      threadId: '8463ed93-1234',
      topic: long,
    }),
  ).toBe(`${other}? You filed it under ${shown('Home')}.`);
});

test('an id named by its title, paging and a revision do not count as left out', () => {
  expect(
    builtIn(
      'move_thread',
      `Move “${shown('Fleet restart')}” (Thread ${shown('8463ed93-1234', 8)}) to ${shown('Home')}?`,
      { threadId: '8463ed93-1234', topic: 'home ' },
    ),
  ).toBeUndefined();
  expect(
    builtIn('search_history', `Search your Threads for “${shown('boiler')}”?`, {
      query: 'boiler',
      limit: 5,
      skip: 10,
    }),
  ).toBeUndefined();
  expect(
    builtIn('update_brief', 'Clear the user brief?', { brief: 'user', revision: 'r1', text: '' }),
  ).toBeUndefined();
});

test.each([
  [
    'update_brief',
    `Replace the user brief with ${shown(long)}?`,
    { brief: 'user', revision: 'r', text: long },
    'Replace the user brief?',
  ],
  [
    'hindsight_retain',
    `Save ${shown(long)} in Hindsight?`,
    { text: long },
    'Save this in Hindsight?',
  ],
  [
    'hindsight_recall',
    `Search Hindsight for ${shown(long)}?`,
    { query: long },
    'Search Hindsight?',
  ],
  [
    'hindsight_reflect',
    `Ask Hindsight to reflect on ${shown(long)}?`,
    { query: long },
    'Ask Hindsight to reflect?',
  ],
  [
    'search_memory',
    `Search shared memory for ${shown(long)}?`,
    { query: long },
    'Search shared memory?',
  ],
  ['read_memory', `Read the memory note ${shown(long)}?`, { id: long }, 'Read this memory note?'],
  [
    'search_history',
    `Search your Threads for “${shown(long)}”?`,
    { query: long },
    'Search your Threads?',
  ],
  ['read_thread', `Read the Thread “${shown(long)}”?`, { threadId: long }, 'Read this Thread?'],
  ['create_topic', `Create the Topic “${shown(long)}”?`, { name: long }, 'Create this Topic?'],
  ['list_threads', 'List your Threads?', { topic: 'Fleet' }, 'List your Threads?'],
  [
    'schedule_history',
    'Read this Schedule’s execution history?',
    { executionId: 'e1' },
    'Read this Schedule’s execution history?',
  ],
])('%s asks a question without its argument', (toolName, request, args, question) => {
  expect(builtIn(toolName, request, args)).toBe(question);
});

test('a Schedule’s proposal, whose slip shows its own scope, leaves nothing out here', () => {
  expect(
    builtIn('create_schedule', `Start “${shown(long)}” with these permissions?`, { name: long }),
  ).toBeUndefined();
});

test('arguments that are no JSON object leave the request as it is', () => {
  expect(leftOut({ toolName: 'create_topic', request: 'x', argumentsText: '{' })).toBeUndefined();
});
