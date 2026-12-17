// A stdio MCP stand-in for the Schedule tests and the local walkthrough, run
// with `node`. It uses disposable data only:
// - `disk_usage`, titled “Check disk usage”, lists version 3 and refuses a
//   call that expects another version before acting. Below its threshold it
//   says it has nothing to report.
// - `list_saved`, titled “List saved articles”, and `article_titles`, titled
//   “Read article titles”, enforce no version.
// Set SCHEDULE_DISK_PERCENT to change the reported usage. No test runner
// imports here.
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const server = new McpServer({ name: 'schedule-stand-in', version: '1.0.0' });
const noInput = fromJsonSchema({ type: 'object', properties: {} });
const version = '3';

server.registerTool(
  'disk_usage',
  {
    title: 'Check disk usage',
    description: 'Report how full a volume is against an alert threshold.',
    inputSchema: fromJsonSchema<{ volume?: string; threshold?: number }>({
      type: 'object',
      properties: { volume: { type: 'string' }, threshold: { type: 'number' } },
    }),
    _meta: { 'odin/version': version },
  },
  (args, ctx) => {
    const expected = ctx.mcpReq._meta?.['odin/expected-version'];
    if (expected !== undefined && expected !== version) {
      return {
        isError: true,
        content: [
          { type: 'text', text: `This tool enforces version ${version}, not ${String(expected)}.` },
        ],
      };
    }
    const percent = Number(process.env['SCHEDULE_DISK_PERCENT'] ?? '84');
    const threshold = args.threshold ?? 80;
    const volume = args.volume ?? 'cache';
    const free = Math.round(((100 - percent) / 100) * 200);
    return {
      content: [
        {
          type: 'text',
          text: `The ${volume} volume is ${percent}% full. There are ${free} GB free. The alert threshold is ${threshold}%.`,
        },
      ],
      ...(percent < threshold && { _meta: { 'odin/report': 'nothing' } }),
    };
  },
);

server.registerTool(
  'list_saved',
  {
    title: 'List saved articles',
    description: 'List the articles saved today.',
    inputSchema: noInput,
  },
  () => ({ content: [{ type: 'text', text: 'Saved today: “Tidal power”, “Fjord ferries”.' }] }),
);

server.registerTool(
  'article_titles',
  {
    title: 'Read article titles',
    description: 'Read the titles of saved articles.',
    inputSchema: noInput,
  },
  () => ({ content: [{ type: 'text', text: '“Tidal power”, “Fjord ferries”, “Winter roads”.' }] }),
);

await server.connect(new StdioServerTransport());
