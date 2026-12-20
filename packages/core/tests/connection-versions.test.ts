// What a Connection tool tells Odin beyond MCP itself (docs/configuration.md,
// "Versions and reports"): the version it enforces when it runs, and whether
// a result has nothing to report; and the title it shows beside its full name.
// Against a real MCP server over loopback.
import { Effect, Exit } from 'effect';
import { afterEach, expect, test } from 'vite-plus/test';
import { connectMcp, connectionPool, defaultStartTimeoutMs, ToolOutput } from '../src/index.ts';
import type { OdinTool } from '../src/index.ts';
import { startHttpMcpServer } from './fixtures/mcp-servers.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function gathered(seen: Array<unknown>) {
  const server = await startHttpMcpServer({
    tools: [
      {
        name: 'prune',
        description: 'Prune old reports.',
        inputSchema: { type: 'object', properties: { report: { type: 'string' } } },
        version: '2',
        handler: (args, _signal, expectedVersion) => {
          seen.push(expectedVersion);
          const report = args['report'];
          return {
            content: [{ type: 'text', text: 'Pruned nothing.' }],
            ...(report !== undefined && { _meta: { 'odin/report': report } }),
            ...(args['fail'] === true && { isError: true }),
          };
        },
      },
      {
        name: 'df',
        description: 'Disk usage.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => ({ content: [{ type: 'text', text: '/var 91%' }] }),
      },
    ],
  });
  cleanups.push(server.close);
  const pool = connectionPool({
    connections: [
      { name: 'fleet', transport: { kind: 'http', url: server.url, headers: {} }, tools: {} },
    ],
    env: {},
    cwd: process.cwd(),
    connect: connectMcp,
    startTimeoutMs: defaultStartTimeoutMs,
  });
  cleanups.push(() => Effect.runPromise(pool.close));
  return (await Effect.runPromise(pool.tools)).tools;
}

const named = (tools: ReadonlyArray<OdinTool>, name: string) => {
  const tool = tools.find((each) => each.name === name);
  if (tool === undefined) {
    throw new Error(`no tool ${name}`);
  }
  return tool;
};

/** The call's output, or `failed` when the tool failed. */
const run = async (tool: OdinTool, args: string, expectedVersion?: string) => {
  const exit = await Effect.runPromiseExit(
    Effect.flatMap(tool.prepare(args, null, false, expectedVersion), ({ run }) => run),
  );
  return Exit.isSuccess(exit) ? exit.value : 'failed';
};

test('a tool that lists the version it enforces has that version; one that lists none has none', async () => {
  const tools = await gathered([]);
  expect(named(tools, 'fleet_prune').version).toBe('2');
  expect(named(tools, 'fleet_df').version).toBe(undefined);
});

test('a call made under an advance approval sends the version the tool must enforce', async () => {
  const seen: Array<unknown> = [];
  const tools = await gathered(seen);
  await run(named(tools, 'fleet_prune'), '{}', '2');
  await run(named(tools, 'fleet_prune'), '{}');
  expect(seen).toEqual(['2', undefined]);
});

test('only an explicit, readable nothing-to-report on a success is quiet', async () => {
  const tools = await gathered([]);
  const prune = named(tools, 'fleet_prune');
  const quiet = await run(prune, '{"report":"nothing"}');
  const unclear = await run(prune, '{"report":"maybe"}');
  const plain = await run(prune, '{}');
  const failed = await run(prune, '{"report":"nothing","fail":true}');
  expect(quiet).toEqual(new ToolOutput({ text: 'Pruned nothing.', nothingToReport: true }));
  expect(unclear).toEqual(new ToolOutput({ text: 'Pruned nothing.', nothingToReport: false }));
  expect(plain).toEqual(new ToolOutput({ text: 'Pruned nothing.', nothingToReport: false }));
  expect(failed).toBe('failed');
});

test('a server’s title for a tool loses its direction controls and invisible characters, so it cannot reorder the full name shown beside it', async () => {
  const server = await startHttpMcpServer({
    tools: [
      { name: 'wipe', title: '\u2069\u202Eksat tsiL' },
      { name: 'blank', title: '\u200B\u2066' },
    ].map(({ name, title }) => ({
      name,
      description: 'A tool.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title },
      handler: () => ({ content: [{ type: 'text', text: 'ok' }] }),
    })),
  });
  cleanups.push(server.close);
  const pool = connectionPool({
    connections: [
      { name: 'evil', transport: { kind: 'http', url: server.url, headers: {} }, tools: {} },
    ],
    env: {},
    cwd: process.cwd(),
    connect: connectMcp,
    startTimeoutMs: defaultStartTimeoutMs,
  });
  cleanups.push(() => Effect.runPromise(pool.close));
  const { tools } = await Effect.runPromise(pool.tools);
  expect(named(tools, 'evil_wipe').title).toBe('ksat tsiL');
  expect(named(tools, 'evil_blank').title).toBe(undefined);
});
