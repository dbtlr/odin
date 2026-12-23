// A version-enforcing, script-backed tool on a local MCP stand-in: `prune`
// runs prune-script.ts on one directory. It lists the version it enforces,
// refuses a call that expects another version before acting, and says it
// has nothing to report when it removed nothing. No test runner imports here.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Effect } from 'effect';
import { connectMcp, connectionPool, defaultStartTimeoutMs } from '../../src/index.ts';
import type { ConnectionPool } from '../../src/index.ts';
import { startHttpMcpServer } from './mcp-servers.ts';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./prune-script.ts', import.meta.url));

export interface PruneServer {
  /** The directory the script prunes; put `old-` files in it with `seed`. */
  readonly directory: string;
  readonly seed: (...names: ReadonlyArray<string>) => void;
  /** Each call that reached the script, by the version it ran under. */
  readonly ran: Array<string>;
  /** Each call the tool refused for a version mismatch. */
  readonly refused: Array<string>;
  /** The version the tool lists, and the version it enforces; change them to change the tool. */
  readonly versions: { listed: string | undefined; enforced: string };
  readonly pool: ConnectionPool;
  readonly close: () => Promise<void>;
}

/** Starts the stand-in as the Connection `fleet`, with `prune` of the Tool class `toolClass`. */
export async function startPruneServer(
  toolClass: 'read' | 'reversible-scoped' | 'consequential' = 'consequential',
): Promise<PruneServer> {
  const directory = mkdtempSync(join(tmpdir(), 'odin-prune-'));
  const ran: Array<string> = [];
  const refused: Array<string> = [];
  const versions: PruneServer['versions'] = { listed: '2', enforced: '2' };
  const server = await startHttpMcpServer({
    tools: [
      {
        name: 'prune',
        description: 'Remove old files from the reports directory.',
        inputSchema: { type: 'object', properties: { keep: { type: 'number' } } },
        get version() {
          return versions.listed;
        },
        handler: async (_args, _signal, expected) => {
          if (expected !== undefined && expected !== versions.enforced) {
            refused.push(String(expected));
            return {
              content: [
                {
                  type: 'text',
                  text: `Refused: this is version ${versions.enforced}, not ${String(expected)}.`,
                },
              ],
              isError: true,
            };
          }
          ran.push(versions.enforced);
          const { stdout } = await run(process.execPath, [script, directory]);
          return {
            content: [{ type: 'text', text: `Removed ${stdout} old files.` }],
            ...(stdout === '0' && { _meta: { 'odin/report': 'nothing' } }),
          };
        },
      },
    ],
  });
  const pool = connectionPool({
    connections: [
      {
        name: 'fleet',
        transport: { kind: 'http', url: server.url, headers: {} },
        tools: { prune: toolClass },
      },
    ],
    env: {},
    cwd: process.cwd(),
    connect: connectMcp,
    startTimeoutMs: defaultStartTimeoutMs,
  });
  return {
    directory,
    seed: (...names) => {
      for (const name of names) {
        writeFileSync(join(directory, name), name);
      }
    },
    ran,
    refused,
    versions,
    pool,
    close: async () => {
      await Effect.runPromise(pool.close);
      await server.close();
      rmSync(directory, { recursive: true });
    },
  };
}
