// Reading the connections section and the Agent's grant (docs/configuration.md,
// "Connections"). A Connection the server cannot read warns and is left out;
// it never fails the file.
import { Schema } from 'effect';
import { expect, test } from 'vite-plus/test';
import { OdinConfig, grantedConnections } from '../src/index.ts';

const agent = {
  name: 'Odin',
  instructions: 'Answer briefly.',
  model: {
    provider: 'openai-compatible',
    baseURL: 'http://127.0.0.1:1/v1',
    model: 'test-model',
    apiKeyEnv: 'ODIN_TEST_KEY',
  },
} as const;

const decode = Schema.decodeUnknownSync(OdinConfig, { onExcessProperty: 'error' });

function granted(connections: unknown, names: ReadonlyArray<string> | undefined) {
  const withAgent = { agent: names === undefined ? agent : { ...agent, connections: names } };
  return grantedConnections(
    decode(connections === undefined ? withAgent : { ...withAgent, connections }),
  );
}

const mimir = {
  name: 'mimir',
  stdio: { command: 'mimir', args: ['mcp'], env: ['MIMIR_HOME'] },
  tools: { list: 'read', create_task: 'reversible-scoped' },
};
const tracker = {
  name: 'tracker',
  http: { url: 'https://tracker.example/mcp', headers: { Authorization: 'TRACKER_AUTH' } },
};

test('the file accepts a connections section and the names the Agent may use', () => {
  expect(() =>
    decode({ agent: { ...agent, connections: ['mimir'] }, connections: [mimir] }),
  ).not.toThrow();
});

test('the Agent gets the Connections it names, read into their transports and Tool classes', () => {
  expect(granted([mimir, tracker], ['mimir', 'tracker'])).toEqual({
    connections: [
      {
        name: 'mimir',
        transport: { kind: 'stdio', command: 'mimir', args: ['mcp'], env: ['MIMIR_HOME'] },
        tools: { list: 'read', create_task: 'reversible-scoped' },
      },
      {
        name: 'tracker',
        transport: {
          kind: 'http',
          url: 'https://tracker.example/mcp',
          headers: { Authorization: 'TRACKER_AUTH' },
        },
        tools: {},
      },
    ],
    warnings: [],
  });
});

test('a Connection the Agent does not name is not granted', () => {
  expect(granted([mimir, tracker], ['tracker']).connections.map(({ name }) => name)).toEqual([
    'tracker',
  ]);
  expect(granted([mimir, tracker], undefined)).toEqual({ connections: [], warnings: [] });
});

test('a stdio Connection keeps its working directory', () => {
  const [read] = granted(
    [{ name: 'local', stdio: { command: './serve', cwd: 'tools' } }],
    ['local'],
  ).connections;
  expect(read?.transport).toEqual({
    kind: 'stdio',
    command: './serve',
    args: [],
    env: [],
    cwd: 'tools',
  });
});

test.each([
  [{ name: 'both', stdio: { command: 'x' }, http: { url: 'http://h/mcp' } }, /both stdio and http/],
  [{ name: 'neither' }, /neither stdio nor http/],
  [{ name: 'Mimir', stdio: { command: 'x' } }, /name/],
  [{ name: 'has_underscore', stdio: { command: 'x' } }, /name/],
  [{ name: 'a'.repeat(25), stdio: { command: 'x' } }, /name/],
  [{ name: 'extra', stdio: { command: 'x' }, colour: 'red' }, /colour/],
  [{ name: 'bad-url', http: { url: 'ftp://h/mcp' } }, /url/],
  [
    { name: 'pasted-key', http: { url: 'http://h/mcp', headers: { Authorization: 'Bearer abc' } } },
    /environment variable/,
  ],
  [{ name: 'bad-env', stdio: { command: 'x', env: ['NOT OK'] } }, /environment variable/],
  ['mimir', /not an object/],
])('Connection %# cannot be read: it is left out with a warning that says why', (entry, why) => {
  const read = granted([entry, tracker], ['tracker']);
  expect(read.connections.map(({ name }) => name)).toEqual(['tracker']);
  expect(read.warnings).toHaveLength(1);
  expect(read.warnings[0]).toMatch(/^Connection 1(, “.+”,)? cannot be read: /);
  expect(read.warnings[0]).toMatch(why);
  expect(read.warnings[0]).toMatch(/runs without it until it is fixed/);
});

test('a name that repeats an earlier Connection makes the later one unreadable', () => {
  const read = granted([tracker, { ...mimir, name: 'tracker' }], ['tracker']);
  expect(read.connections).toHaveLength(1);
  expect(read.connections[0]?.transport.kind).toBe('http');
  expect(read.warnings).toEqual([
    expect.stringMatching(/^Connection 2, “tracker”, cannot be read: .*repeats an earlier/),
  ]);
});

test('a tools entry that is not a Tool class leaves that tool consequential, with a warning', () => {
  const read = granted([{ ...mimir, tools: { list: 'read', drop: 'destructive' } }], ['mimir']);
  expect(read.connections[0]?.tools).toEqual({ list: 'read' });
  expect(read.warnings).toEqual([expect.stringMatching(/mimir.*drop.*destructive.*consequential/)]);
});

test('a tools entry that is not text leaves only that tool consequential', () => {
  const read = granted([{ ...mimir, tools: { list: 'read', drop: 1, gone: null } }], ['mimir']);
  expect(read.connections.map(({ name }) => name)).toEqual(['mimir']);
  expect(read.connections[0]?.tools).toEqual({ list: 'read' });
  expect(read.warnings).toEqual([
    expect.stringMatching(/mimir.*drop.*1.*consequential/),
    expect.stringMatching(/mimir.*gone.*null.*consequential/),
  ]);
});

test('a connections value that is not an array gives the Agent no Connections, with a warning', () => {
  const read = granted({ mimir }, ['mimir']);
  expect(read.connections).toEqual([]);
  expect(read.warnings).toContainEqual(
    expect.stringMatching(/connections section cannot be read: it is not a list/),
  );
});

test('a name the Agent grants that no readable Connection has is ignored, with a warning', () => {
  const read = granted([tracker], ['tracker', 'jira']);
  expect(read.connections.map(({ name }) => name)).toEqual(['tracker']);
  expect(read.warnings).toEqual([expect.stringMatching(/jira/)]);
});
