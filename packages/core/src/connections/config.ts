import { Result, Schema } from 'effect';
import { isEnvVarName, isHttpUrl } from '../agent-config.ts';
import type { OdinConfig } from '../agent-config.ts';
import { ToolClass } from '../thread-store/events.ts';

// The Connections a file defines and the ones the Agent may use
// (docs/configuration.md, "Connections"). A Connection is not core: one the
// server cannot read is left out with a warning, and never fails the file.

/** How Odin reaches a Connection's server. */
export type ConnectionTransport =
  | {
      readonly kind: 'stdio';
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      /** The names of the variables the child receives from the server's environment. */
      readonly env: ReadonlyArray<string>;
      /** The child's working directory, against the server's; none for the server's own. */
      readonly cwd: string | undefined;
    }
  | {
      readonly kind: 'http';
      readonly url: string;
      /** Each header's name, to the name of the variable that holds its value. */
      readonly headers: Readonly<Record<string, string>>;
    };

/** One Connection, read: its name, its transport, and the Tool class of each tool it names. */
export interface ConnectionConfig {
  readonly name: string;
  readonly transport: ConnectionTransport;
  /** By the server's own tool name. A tool not here is consequential. */
  readonly tools: Readonly<Record<string, ToolClass>>;
}

/** The Connections the Agent may use, and a warning for each thing the server could not read. */
export interface GrantedConnections {
  readonly connections: ReadonlyArray<ConnectionConfig>;
  readonly warnings: ReadonlyArray<string>;
}

const isConnectionName = Schema.makeFilter<string>(
  (value) =>
    /^[a-z][a-z0-9-]{0,23}$/.test(value) ||
    'Expected a name of lowercase letters, digits and hyphens, starting with a letter, at most 24 characters',
);
const EnvName = Schema.String.check(isEnvVarName);

const Entry = Schema.Struct({
  name: Schema.String.check(isConnectionName),
  stdio: Schema.optionalKey(
    Schema.Struct({
      command: Schema.NonEmptyString,
      args: Schema.optionalKey(Schema.Array(Schema.String)),
      env: Schema.optionalKey(Schema.Array(EnvName)),
      cwd: Schema.optionalKey(Schema.NonEmptyString),
    }),
  ),
  http: Schema.optionalKey(
    Schema.Struct({
      url: Schema.String.check(isHttpUrl),
      headers: Schema.optionalKey(Schema.Record(Schema.String, EnvName)),
    }),
  ),
  // Any value, so one that is not a Tool class leaves only its own tool consequential.
  tools: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});
type Entry = typeof Entry.Type;

const decodeEntry = Schema.decodeUnknownResult(Entry, { onExcessProperty: 'error', errors: 'all' });
const isToolClass = Schema.is(ToolClass);

const unreadable = (place: number, entry: unknown, why: string) => {
  const name =
    typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string'
      ? `, “${entry.name}”,`
      : '';
  // A schema's message spans lines; the closing sentence then takes its own.
  const gap = why.includes('\n') ? '\n' : ' ';
  return `Connection ${place}${name} cannot be read: ${why}${gap}The Agent runs without it until it is fixed.`;
};

function transportOf(entry: Entry): ConnectionTransport | string {
  const { stdio, http } = entry;
  if (stdio !== undefined && http !== undefined) {
    return 'it has both stdio and http. Name one.';
  }
  if (stdio !== undefined) {
    return {
      kind: 'stdio',
      command: stdio.command,
      args: stdio.args ?? [],
      env: stdio.env ?? [],
      cwd: stdio.cwd,
    };
  }
  if (http !== undefined) {
    return { kind: 'http', url: http.url, headers: http.headers ?? {} };
  }
  return 'it has neither stdio nor http. Name one.';
}

/**
 * Reads the file's `connections` section: each Connection it can read, and a
 * warning for each it cannot, or for the whole section when it is not a list.
 */
function readConnections(section: unknown): GrantedConnections {
  if (section === undefined) {
    return { connections: [], warnings: [] };
  }
  if (!Array.isArray(section)) {
    return {
      connections: [],
      warnings: [
        'The connections section cannot be read: it is not a list. The Agent runs without Connections until it is fixed.',
      ],
    };
  }
  const connections: Array<ConnectionConfig> = [];
  const warnings: Array<string> = [];
  section.forEach((value: unknown, index) => {
    const place = index + 1;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warnings.push(unreadable(place, value, 'it is not an object.'));
      return;
    }
    const decoded = decodeEntry(value);
    if (Result.isFailure(decoded)) {
      warnings.push(unreadable(place, value, decoded.failure.message));
      return;
    }
    const entry = decoded.success;
    if (connections.some(({ name }) => name === entry.name)) {
      warnings.push(
        unreadable(place, value, `its name ${entry.name} repeats an earlier Connection's.`),
      );
      return;
    }
    const transport = transportOf(entry);
    if (typeof transport === 'string') {
      warnings.push(unreadable(place, value, transport));
      return;
    }
    const tools: Record<string, ToolClass> = {};
    for (const [tool, toolClass] of Object.entries(entry.tools ?? {})) {
      if (isToolClass(toolClass)) {
        tools[tool] = toolClass;
      } else {
        warnings.push(
          `The Connection ${entry.name} gives its tool ${tool} the Tool class ${JSON.stringify(toolClass)}, which is not read, reversible-scoped or consequential, so the tool is consequential until it is fixed.`,
        );
      }
    }
    connections.push({ name: entry.name, transport, tools });
  });
  return { connections, warnings };
}

/**
 * The Connections the Agent may use: those `agent.connections` names that the
 * `connections` section defines and the server can read, in the section's
 * order, with a warning for everything it could not read and for each name
 * the Agent grants that no readable Connection has. Reads no environment.
 */
export function grantedConnections(
  config: Pick<OdinConfig, 'agent' | 'connections'>,
): GrantedConnections {
  const read = readConnections(config.connections);
  const names = config.agent.connections ?? [];
  const unknown = names.filter((name) => !read.connections.some((each) => each.name === name));
  return {
    connections: read.connections.filter(({ name }) => names.includes(name)),
    warnings: [
      ...read.warnings,
      ...unknown.map(
        (name) =>
          `agent.connections names the Connection ${name}, which no readable Connection has, so the Agent runs without it.`,
      ),
    ],
  };
}
