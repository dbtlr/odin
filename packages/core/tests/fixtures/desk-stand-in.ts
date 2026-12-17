// A stdio MCP stand-in for a planning board or a notes service, run with
// `node desk-stand-in.ts <boards|notes> <directory>`. It serves disposable
// sample data only, read from `<directory>/desk.json` at every call so a test
// can change what the next call sees, and appends every call it receives to
// `<directory>/calls.jsonl`, so a test can count the reads a Schedule made.
// - boards: `cards`, titled “Read board cards”, lists a board's cards with
//   their status; `archive_card`, titled “Archive a card”, writes.
// - notes: `today`, titled “Read today’s notes”; `add_note`, titled “Add a
//   note”, writes.
// No test runner imports here.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Schema } from 'effect';

const [kind, directory] = process.argv.slice(2);
if ((kind !== 'boards' && kind !== 'notes') || directory === undefined) {
  throw new Error('Run as: node desk-stand-in.ts <boards|notes> <directory>');
}

/** The sample data a test writes: boards of cards by name, and today's notes. */
const Desk = Schema.Struct({
  boards: Schema.Record(
    Schema.String,
    Schema.Array(Schema.Struct({ title: Schema.String, status: Schema.String })),
  ),
  notes: Schema.Array(Schema.String),
});
type Desk = typeof Desk.Type;

const dataFile = join(directory, 'desk.json');
const decodeDesk = Schema.decodeUnknownSync(Schema.fromJsonString(Desk));
const desk = (): Desk => decodeDesk(readFileSync(dataFile, 'utf8'));

/** Records one call, then answers it from the data as it is now. */
function served(tool: string, args: unknown, answer: (data: Desk) => string) {
  appendFileSync(
    join(directory, 'calls.jsonl'),
    `${JSON.stringify({ connection: kind, tool, args })}\n`,
  );
  return { content: [{ type: 'text' as const, text: answer(desk()) }] };
}

const server = new McpServer({ name: `desk-${kind}`, version: '1.0.0' });

if (kind === 'boards') {
  server.registerTool(
    'cards',
    {
      title: 'Read board cards',
      description: 'List the cards on a board with their status.',
      inputSchema: fromJsonSchema<{ board: string }>({
        type: 'object',
        properties: { board: { type: 'string' } },
        required: ['board'],
      }),
    },
    (args) =>
      served('cards', args, (data) => {
        const cards = data.boards[args.board];
        return cards === undefined
          ? `There is no board named ${args.board}.`
          : `Board ${args.board}: ${cards.map(({ title, status }) => `${title} (${status})`).join('; ')}.`;
      }),
  );
  server.registerTool(
    'archive_card',
    {
      title: 'Archive a card',
      description: 'Archive one card on a board.',
      inputSchema: fromJsonSchema<{ board: string; title: string }>({
        type: 'object',
        properties: { board: { type: 'string' }, title: { type: 'string' } },
        required: ['board', 'title'],
      }),
    },
    (args) => served('archive_card', args, () => `Archived ${args.title}.`),
  );
} else {
  server.registerTool(
    'today',
    {
      title: 'Read today’s notes',
      description: 'Read the notes written today.',
      inputSchema: fromJsonSchema({ type: 'object', properties: {} }),
    },
    (args) => served('today', args, (data) => `Today’s notes: ${data.notes.join(' / ')}.`),
  );
  server.registerTool(
    'add_note',
    {
      title: 'Add a note',
      description: 'Add a note to today’s notes.',
      inputSchema: fromJsonSchema<{ text: string }>({
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      }),
    },
    (args) =>
      served('add_note', args, (data) => {
        writeFileSync(dataFile, JSON.stringify({ ...data, notes: [...data.notes, args.text] }));
        return `Added the note “${args.text}”.`;
      }),
  );
}

await server.connect(new StdioServerTransport());
