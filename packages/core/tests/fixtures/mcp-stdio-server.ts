// A stdio MCP server for the Connections tests, run as a child process with
// `node`. Tool `env` returns the JSON of the environment it was started with;
// tool `exit` ends the process so a test can see the connection close.
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const server = new McpServer({ name: 'test-stdio-server', version: '1.0.0' });
const noInput = fromJsonSchema({ type: 'object', properties: {} });

// Vite+'s task runner (`vp run`) traces file access through a preload library,
// which adds these to every process started beneath it, whatever environment
// the process was given. They are the runner's, never the client's.
const runnerVariables = new Set(['LD_PRELOAD', 'FSPY_PAYLOAD']);

/** This process's environment, without the task runner's own variables. */
const ownEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !runnerVariables.has(name)));

server.registerTool(
  'env',
  { description: 'The environment variables of this process.', inputSchema: noInput },
  () => ({ content: [{ type: 'text', text: JSON.stringify(ownEnv()) }] }),
);
server.registerTool('exit', { description: 'Ends this process.', inputSchema: noInput }, () => {
  setImmediate(() => process.exit(0));
  return { content: [{ type: 'text', text: 'exiting' }] };
});

await server.connect(new StdioServerTransport());
