import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import type { ContentBlock } from '@modelcontextprotocol/client';
import { DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/client/stdio';
import { convertSchemaToJsonSchema } from '@tanstack/ai';
import type { JSONSchema, SchemaInput } from '@tanstack/ai';
import { createMCPClient } from '@tanstack/ai-mcp';
import { stdioTransport } from '@tanstack/ai-mcp/stdio';
import { Effect } from 'effect';
import { invisible } from '../invisible.ts';
import { isCallableToolName } from '../tools.ts';
import type { OdinTool } from '../tools.ts';
import type { ConnectionConfig } from './config.ts';
import { inputCheck } from './input-schema.ts';
import { connectionMeta, connectionTool } from './tools.ts';
import type { ConnectionCall, ConnectionContent, ListedTool } from './tools.ts';

// The Agent's Connections, started and kept open across Runs
// (docs/configuration.md, "Starting and failing"). Each time a Run starts or
// continues it lists the tools of every Connection that answers in time. A
// Connection that fails to start or to list is left out of that Run with a
// warning, and the next Run starts it again; one that closes is started again
// the same way. A start that runs past its time keeps going, and a later Run
// uses the Connection once it has answered.

/** A connected server: its tools as it lists them, a call to one, and a way to close it. */
export interface ConnectionClient {
  readonly tools: () => Promise<ReadonlyArray<ListedTool>>;
  readonly callTool: ConnectionCall;
  readonly close: () => Promise<void>;
}

/** What a Connection is started with. `onClose` runs when the server closes the connection. */
export interface ConnectContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly onClose: () => void;
}

/** Starts a Connection's server, or fails with a sentence that says why. */
export type ConnectClient = (
  connection: ConnectionConfig,
  context: ConnectContext,
) => Promise<ConnectionClient>;

/** The tools a Run offers from the Agent's Connections, and a warning for each Connection left out. */
export interface GatheredTools {
  readonly tools: ReadonlyArray<OdinTool>;
  readonly warnings: ReadonlyArray<string>;
}

/** The Agent's Connections. */
export interface ConnectionPool {
  /** Gathers the tools of each Connection, starting any that is not open. Never fails. */
  readonly tools: Effect.Effect<GatheredTools>;
  /** Closes every open Connection. */
  readonly close: Effect.Effect<void>;
}

/** How long a Connection may take to start and list its tools before a Run goes without it. */
export const defaultStartTimeoutMs = 10_000;

/**
 * Why a Connection failed, as one sentence: each message down the error's
 * cause chain, since the library wraps every failure to connect in one of its
 * own. Each of `secrets` is replaced by the name of the variable that holds
 * it, because a library can repeat a header's value in its message.
 */
function reasonOf(cause: unknown, secrets: ReadonlyArray<readonly [string, string]>): string {
  const messages: Array<string> = [];
  let current = cause;
  while (current !== undefined && messages.length < 8) {
    messages.push(current instanceof Error ? current.message : String(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  let reason = messages.join(': ').trim();
  for (const [variable, value] of secrets) {
    reason = reason.replaceAll(value, `[the value of ${variable}]`);
  }
  return /[.!?]$/.test(reason) ? reason : `${reason}.`;
}

/**
 * The values a Connection's warnings must never repeat: each header's value,
 * whole and line by line, with the variable that holds it.
 */
function secretsOf(
  connection: ConnectionConfig,
  env: ConnectContext['env'],
): ReadonlyArray<readonly [string, string]> {
  if (connection.transport.kind !== 'http') {
    return [];
  }
  return Object.values(connection.transport.headers).flatMap((variable) => {
    const value = env[variable];
    if (value === undefined || value === '') {
      return [];
    }
    const lines = value.split(/\r?\n/).filter((line) => line.trim() !== '' && line !== value);
    return [value, ...lines].map((secret) => [variable, secret] as const);
  });
}

/** The value of a variable the configuration names, which must be set and not empty. */
function required(variable: string, env: ConnectContext['env']): string {
  const value = env[variable];
  if (value === undefined || value === '') {
    throw new Error(`it needs the variable ${variable}, which is not set or is empty.`);
  }
  return value;
}

/** The value of each header, from the variable the configuration names for it. */
function headersOf(headers: Readonly<Record<string, string>>, env: ConnectContext['env']) {
  return Object.fromEntries(
    Object.entries(headers).map(([header, variable]) => [header, required(variable, env)]),
  );
}

/** The program a stdio Connection runs: a path against `cwd`, or a name found on the server's `PATH`. */
async function programOf(command: string, env: ConnectContext['env'], cwd: string) {
  if (command.includes('/')) {
    return resolve(cwd, command);
  }
  for (const directory of (env['PATH'] ?? '').split(delimiter)) {
    const candidate = join(directory, command);
    if (
      directory !== '' &&
      (await access(candidate, constants.X_OK).then(
        () => true,
        () => false,
      ))
    ) {
      return candidate;
    }
  }
  throw new Error(`it cannot find the command ${command} on the server's PATH.`);
}

/**
 * A stdio child's environment: only the variables the configuration names,
 * each with the server's value. The MCP SDK adds HOME, PATH and a few more
 * to every child unless they are set here, and Node leaves out a variable
 * whose value is undefined, so each of them is withheld that way.
 */
function childEnvOf(named: ReadonlyArray<string>, env: ConnectContext['env']) {
  const childEnv = Object.fromEntries(
    named.flatMap((variable) => {
      const value = env[variable];
      return value === undefined ? [] : [[variable, value]];
    }),
  );
  for (const variable of DEFAULT_INHERITED_ENV_VARS) {
    if (!Object.hasOwn(childEnv, variable)) {
      Reflect.set(childEnv, variable, undefined);
    }
  }
  return childEnv;
}

/** A part of a result as Odin passes it on: text, or what names a part that is not text. */
function contentOf(part: ContentBlock): ConnectionContent {
  switch (part.type) {
    case 'text':
      return { type: 'text', text: part.text };
    case 'image':
    case 'audio':
      return { type: part.type, data: '', mimeType: part.mimeType };
    case 'resource_link':
      return { type: 'resource_link', uri: part.uri };
    case 'resource':
      return { type: 'resource', resource: { uri: part.resource.uri } };
    default:
      return { type: 'text', text: '[a part Odin cannot read]' };
  }
}

/**
 * A listed tool's input schema, as JSON Schema. The library types a listed
 * tool's schema loosely; the server sent JSON Schema, which this keeps.
 */
function listedSchema(tool: { readonly inputSchema?: SchemaInput }): JSONSchema | undefined {
  return convertSchemaToJsonSchema(tool.inputSchema);
}

/**
 * The version each tool of a server says it enforces, from the `_meta` of its
 * listing (docs/configuration.md, "Versions and reports"). A value that is
 * not a nonempty string is no version.
 */
async function versionsOf(client: {
  readonly request: Awaited<ReturnType<typeof createMCPClient>>['request'];
}): Promise<ReadonlyMap<string, { readonly version?: string; readonly title?: string }>> {
  const listed = new Map<string, { version?: string; title?: string }>();
  let cursor: string | undefined;
  do {
    const page = await client.request({
      method: 'tools/list',
      params: cursor === undefined ? {} : { cursor },
    });
    for (const tool of page.tools) {
      const version: unknown = tool._meta?.[connectionMeta.version];
      // The server's name for people, shown beside the tool's own name; never trusted for more.
      // Without direction controls and other invisible characters, it cannot reorder that name.
      const given: unknown = tool.title ?? tool.annotations?.title;
      const title = typeof given === 'string' ? given.replaceAll(invisible, '').trim() : '';
      listed.set(tool.name, {
        ...(typeof version === 'string' && version !== '' && { version }),
        ...(title !== '' && { title }),
      });
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return listed;
}

/** Starts a Connection's server through the MCP client of TanStack AI. */
export const connectMcp: ConnectClient = async (connection, { env, cwd, onClose }) => {
  const { transport } = connection;
  const client = await createMCPClient({
    transport:
      transport.kind === 'http'
        ? { type: 'http', url: transport.url, headers: headersOf(transport.headers, env) }
        : stdioTransport({
            command: await programOf(transport.command, env, cwd),
            args: [...transport.args],
            env: childEnvOf(transport.env, env),
            cwd: transport.cwd === undefined ? cwd : resolve(cwd, transport.cwd),
          }),
    onClose,
  });
  return {
    tools: async () => {
      const listed = await client.tools();
      const versions = await versionsOf(client);
      return listed.map((tool) => {
        const { version, title } = versions.get(tool.metadata.mcp.serverToolName) ?? {};
        return {
          name: tool.name,
          description: tool.description,
          inputSchema: listedSchema(tool),
          ...(version !== undefined && { version }),
          ...(title !== undefined && { title }),
        };
      });
    },
    callTool: async (name, args, signal, expectedVersion) => {
      const result = await client.callTool(name, args, {
        signal,
        ...(expectedVersion !== undefined && {
          meta: { [connectionMeta.expectedVersion]: expectedVersion },
        }),
      });
      const report: unknown = result._meta?.[connectionMeta.report];
      return {
        content: result.content.map(contentOf),
        structuredContent: result.structuredContent,
        isError: result.isError === true,
        ...(typeof report === 'string' && { report }),
      };
    },
    close: () => client.close(),
  };
};

/** What a start that runs past its time rejects with. */
const startTimeout = Symbol('startTimeout');

/** Settles with `promise`, or rejects with `startTimeout` after `ms`, leaving `promise` to finish. */
function within<A>(promise: Promise<A>, ms: number): Promise<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(startTimeout), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * The Agent's Connections `connections`, started with `connect` in `env` and
 * `cwd`. A Connection starts the first time a Run gathers tools, and stays
 * open; one that fails, or closes, starts again at the next gathering.
 */
export function connectionPool({
  connections,
  env,
  cwd,
  connect = connectMcp,
  startTimeoutMs = defaultStartTimeoutMs,
}: {
  readonly connections: ReadonlyArray<ConnectionConfig>;
  readonly env: ConnectContext['env'];
  readonly cwd: string;
  readonly connect?: ConnectClient;
  readonly startTimeoutMs?: number;
}): ConnectionPool {
  // The Connection in progress or open, by name; absent when it must start.
  const opened = new Map<string, Promise<ConnectionClient>>();
  // Kept for the pool's life: a schema compiles once, and warns once when it cannot.
  const check = inputCheck();
  const forget = (name: string, which: Promise<ConnectionClient>) => {
    if (opened.get(name) === which) {
      opened.delete(name);
    }
  };

  const open = (connection: ConnectionConfig): Promise<ConnectionClient> => {
    const current = opened.get(connection.name);
    if (current !== undefined) {
      return current;
    }
    const starting: Promise<ConnectionClient> = connect(connection, {
      env,
      cwd,
      onClose: () => forget(connection.name, starting),
    });
    opened.set(connection.name, starting);
    starting.catch(() => forget(connection.name, starting));
    return starting;
  };

  // Lists the tools of the Connection as it is now, starting it when it is not
  // open. A Connection that cannot list is closed, so the next Run starts it again.
  const listed = async (connection: ConnectionConfig) => {
    const starting = open(connection);
    const client = await starting;
    try {
      return { client, listed: await client.tools() };
    } catch (error) {
      forget(connection.name, starting);
      await client.close().catch(() => undefined);
      throw error;
    }
  };

  const toolsOf = (connection: ConnectionConfig) =>
    Effect.tryPromise({
      try: () => within(listed(connection), startTimeoutMs),
      catch: (cause) =>
        cause === startTimeout
          ? `The Connection ${connection.name} did not answer within ${startTimeoutMs / 1000} seconds, so this Run goes without it. Odin keeps waiting for it, and a later Run uses it once it answers.`
          : `The Connection ${connection.name} could not start: ${reasonOf(cause, secretsOf(connection, env))} The Agent runs without it until it starts; Odin tries it again when the next Run starts or continues.`,
    }).pipe(
      Effect.map(({ client, listed: tools }) => ({
        tools: tools.map((tool) =>
          connectionTool({
            connection: connection.name,
            listed: tool,
            tools: connection.tools,
            call: client.callTool,
            check,
          }),
        ),
        warnings: [],
      })),
      Effect.catch((error) => Effect.succeed({ tools: [], warnings: [error] })),
    );

  return {
    tools: Effect.map(
      Effect.forEach(connections, toolsOf, { concurrency: 'unbounded' }),
      (gathered): GatheredTools => ({
        tools: gathered.flatMap(({ tools }) => tools),
        warnings: gathered.flatMap(({ warnings }) => warnings),
      }),
    ),
    close: Effect.promise(async () => {
      const open = [...opened.values()];
      opened.clear();
      await Promise.all(
        open.map((each) => each.then((client) => client.close()).catch(() => undefined)),
      );
    }),
  };
}

/**
 * Odin's own tools, then each Connection tool that a model can call by its
 * full name and that no tool before it has, with a warning for each one left
 * out (docs/configuration.md, "The tools the Agent sees").
 */
export function toolsBeside(
  own: ReadonlyArray<OdinTool>,
  fromConnections: ReadonlyArray<OdinTool>,
): GatheredTools {
  const tools = [...own];
  const warnings: Array<string> = [];
  for (const tool of fromConnections) {
    if (!isCallableToolName(tool.name)) {
      warnings.push(
        `The Connection ${tool.connection ?? ''} has a tool whose full name ${tool.name} is not 1 to 64 letters, digits, underscores or hyphens, so the Agent runs without it.`,
      );
    } else if (tools.some(({ name }) => name === tool.name)) {
      warnings.push(
        `The Connection ${tool.connection ?? ''} has a tool whose full name ${tool.name} another tool already has, so the Agent runs without it.`,
      );
    } else {
      tools.push(tool);
    }
  }
  return { tools, warnings };
}
