import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { judgeInstructions, nothingToReportMarker, runWaitingNotice } from '@odin/core';
import { Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { SchedulesView } from '../src/schedule-api.ts';
import { warpClock } from './fixtures/warped-clock.ts';
import type { WarpedClock } from './fixtures/warped-clock.ts';

// The whole Schedule workflow as the owner meets it (ODIN-30): the owner asks
// in chat, the Agent creates and changes an ordinary Schedule with its
// Schedule tools, the owner answers one combined Approval, and the scheduler
// runs the Schedule against two live local test Connections, a board and a
// notes service serving disposable data. Nothing is installed, registered or
// configured after the server starts: the test only talks to the server's
// routes, and reads what the Connections and the model were sent. The
// model is a local script; the clock is warped forward so hourly firings
// take no real time.

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const deskServer = fileURLToPath(
  new URL('../../../packages/core/tests/fixtures/desk-stand-in.ts', import.meta.url),
);
const minute = 60_000;
const scheduledMarker = 'You are working on a Schedule’s firing';
const ownerThread = 'owner-desk';
const ownerBrief = 'The owner prefers terse reports and lives in Oslo.';
const firstInstructions =
  'Read the Ops board and today’s notes. Report what changed, and list blocked cards.';
const secondInstructions =
  'Read only the Ops board. Start the report with the number of blocked cards.';

/** One scripted model reply: tool calls, text, or an HTTP error status. */
interface Reply {
  readonly text?: string;
  readonly calls?: ReadonlyArray<{ readonly name: string; readonly args: unknown }>;
  readonly status?: number;
}

const ModelBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      messages: Schema.Array(
        Schema.Struct({
          role: Schema.String,
          content: Schema.optional(Schema.Unknown),
          tool_call_id: Schema.optional(Schema.String),
        }),
      ),
      tools: Schema.optional(
        Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) })),
      ),
    }),
  ),
);

type Channel = 'owner' | 'schedule' | 'judge' | 'memory';

/** One request the model stand-in received, decoded. */
interface ModelRequest {
  readonly channel: Channel;
  readonly raw: string;
  readonly system: string;
  readonly messages: ReadonlyArray<{ role: string; content: string; toolCallId?: string }>;
  readonly tools: ReadonlyArray<string>;
}

const scripts: Record<'owner' | 'schedule' | 'judge', Array<Reply>> = {
  owner: [],
  schedule: [],
  judge: [],
};
const requests: Array<ModelRequest> = [];
/** Requests that found no scripted reply; the test fails if any arrive. */
const unscripted: Array<ModelRequest> = [];

let clock: WarpedClock;
let model: Server;
let app: ViteDevServer;
let directory: string;
let deskDirectory: string;
let configFile: string;
let configBefore: string;
let callCounter = 0;

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) =>
        typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : '',
      )
      .join('');
  }
  return '';
}

function decodeRequest(raw: string): ModelRequest {
  const body = ModelBody(raw);
  const system = body.messages
    .filter(({ role }) => role === 'system')
    .map(({ content }) => textOf(content))
    .join('\n');
  const channel: Channel = system.includes(judgeInstructions.slice(0, 40))
    ? 'judge'
    : raw.includes('Condense the shared memory profile')
      ? 'memory'
      : system.includes(scheduledMarker)
        ? 'schedule'
        : 'owner';
  return {
    channel,
    raw,
    system,
    messages: body.messages
      .filter(({ role }) => role !== 'system')
      .map(({ role, content, tool_call_id }) => ({
        role,
        content: textOf(content),
        ...(tool_call_id !== undefined && { toolCallId: tool_call_id }),
      })),
    tools: (body.tools ?? []).map((tool) => tool.function.name),
  };
}

function chunk(delta: unknown, finish: string | null = null): string {
  const body = {
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  return `data: ${JSON.stringify(body)}\n\n`;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Array<Buffer> = [];
  for await (const part of request) {
    chunks.push(Buffer.from(part));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The model stand-in: answers each request from its channel's script, in order. */
function startModel(): Promise<number> {
  model = createHttpServer((request, response) => {
    void readBody(request).then((raw) => {
      const received = decodeRequest(raw);
      requests.push(received);
      const reply: Reply | undefined =
        received.channel === 'memory'
          ? { text: '{"profile":"The owner prefers terse reports."}' }
          : scripts[received.channel].shift();
      if (reply === undefined) {
        unscripted.push(received);
      }
      const answer = reply ?? { text: 'UNSCRIPTED' };
      if (answer.status !== undefined) {
        response.writeHead(answer.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'The model stand-in refused.' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(chunk({ role: 'assistant', content: answer.text ?? '' }));
      for (const [index, call] of (answer.calls ?? []).entries()) {
        callCounter += 1;
        response.write(
          chunk({
            tool_calls: [
              {
                index,
                id: `call-${callCounter}`,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              },
            ],
          }),
        );
      }
      response.write(chunk({}, (answer.calls ?? []).length > 0 ? 'tool_calls' : 'stop'));
      response.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => {
    model.listen(0, '127.0.0.1', () => {
      const address = model.address();
      if (address === null || typeof address === 'string') {
        throw new Error('The model stand-in is not listening on a TCP port');
      }
      resolve(address.port);
    });
  });
}

/** The sample board and notes the Connections serve; a test changes them between firings. */
interface Desk {
  readonly boards: Record<string, ReadonlyArray<{ title: string; status: string }>>;
  readonly notes: ReadonlyArray<string>;
}

const writeDesk = (desk: Desk) => writeFile(join(deskDirectory, 'desk.json'), JSON.stringify(desk));

/** Decodes one call from a line of the test Connections' shared log. */
const decodeDeskCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ connection: Schema.String, tool: Schema.String, args: Schema.Unknown }),
  ),
);

/** Every call the test Connections received, in order. */
async function deskCalls() {
  const text = await readFile(join(deskDirectory, 'calls.jsonl'), 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => decodeDeskCall(line));
}

beforeAll(async () => {
  // Installed first, so every timer the server sets is on the warped clock.
  clock = warpClock();
  const port = await startModel();
  directory = await mkdtemp(join(tmpdir(), 'odin-schedule-workflow-'));
  deskDirectory = join(directory, 'desk');
  await mkdir(deskDirectory);
  await writeDesk({
    boards: {
      Ops: [
        { title: 'Rotate keys', status: 'doing' },
        { title: 'Release notes', status: 'blocked' },
      ],
      Garden: [{ title: 'Plant bulbs', status: 'todo' }],
    },
    notes: ['Call the ferry office', 'Draft the quarterly plan'],
  });
  configFile = join(directory, 'odin.config.json');
  const stdio = (kind: string) => ({
    command: 'node',
    args: [deskServer, kind, deskDirectory],
    env: ['PATH'],
  });
  await writeFile(
    configFile,
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model: {
          provider: 'openai-compatible',
          baseURL: `http://127.0.0.1:${port}/v1`,
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
        connections: ['boards', 'notes'],
      },
      compaction: { windows: [{ provider: 'Default', model: 'test-model', tokens: 32_000 }] },
      store: { file: join(directory, 'odin.db') },
      connections: [
        // The board's archive_card and the notes' add_note stay unlisted, so consequential.
        { name: 'boards', stdio: stdio('boards'), tools: { cards: 'read' } },
        { name: 'notes', stdio: stdio('notes'), tools: { today: 'read' } },
      ],
    }),
  );
  configBefore = await readFile(configFile, 'utf8');
  process.env['ODIN_CONFIG'] = configFile;
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
});

afterAll(async () => {
  await app?.close();
  await new Promise((resolve) => {
    model?.close(resolve);
  });
  clock?.restore();
  if (directory !== undefined) {
    await rm(directory, { recursive: true });
  }
  delete process.env['ODIN_CONFIG'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
});

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function appUrl(path: string): URL {
  const url = app.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error('The Odin app has no local URL');
  }
  return new URL(path, url);
}

function post(path: string, body: unknown): Promise<Response> {
  return fetch(appUrl(path), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const decodeSse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      name: Schema.optional(Schema.String),
      value: Schema.optional(
        Schema.Struct({ approvals: Schema.optional(Schema.Array(Schema.String)) }),
      ),
    }),
  ),
);

function sseEvents(body: string) {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => decodeSse(line.slice('data: '.length)));
}

let runCounter = 0;

/** The owner writes `content` in their chat Thread; answers the Run's events once its stream ends. */
async function say(content: string) {
  runCounter += 1;
  const response = await post('/api/chat', {
    threadId: ownerThread,
    runId: `owner-run-${runCounter}`,
    messages: [{ id: `message-${runCounter}`, role: 'user', content }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  });
  expect(response.status).toBe(200);
  return sseEvents(await response.text());
}

/** The owner answers a waiting Approval in their chat Thread, and the continued Run is followed to its end. */
async function answer(approvalId: string, verdict: 'approved' | 'declined') {
  const response = await post('/api/chat/approval', {
    threadId: ownerThread,
    approvalId,
    answer: verdict,
  });
  expect(response.status).toBe(200);
  const { activeRun } = await response.json();
  const followed = await fetch(
    appUrl(`/api/chat?offset=-1&runId=${encodeURIComponent(activeRun.runId)}`),
  );
  return sseEvents(await followed.text());
}

const decodeSchedules = Schema.decodeUnknownSync(SchedulesView);

/** What the owner's Schedules page reads: every Schedule, and with `query` one's runs or one run. */
async function schedules(query = '') {
  const response = await fetch(appUrl(`/api/schedules${query}`));
  expect(response.status).toBe(200);
  return decodeSchedules(await response.json());
}

const decodeThreadView = Schema.decodeUnknownSync(
  Schema.Struct({
    transcript: Schema.Array(
      Schema.Struct({
        approvals: Schema.optional(
          Schema.Array(
            Schema.Struct({
              toolName: Schema.String,
              proposal: Schema.optional(
                Schema.Struct({
                  added: Schema.Array(Schema.Unknown),
                  scope: Schema.Struct({ access: Schema.Unknown }),
                }),
              ),
            }),
          ),
        ),
      }),
    ),
    reports: Schema.Array(
      Schema.Struct({
        scheduleId: Schema.String,
        executionId: Schema.String,
        text: Schema.String,
        author: Schema.String,
        deliveredAt: Schema.String,
      }),
    ),
  }),
);

/** What schedule_history answered the owner's Agent: a listing, or one execution in full. */
const decodeHistory = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      executionId: Schema.optional(Schema.String),
      executions: Schema.optional(
        Schema.Array(
          Schema.Struct({
            executionId: Schema.String,
            dueAt: Schema.String,
            startedAt: Schema.String,
            endedAt: Schema.NullOr(Schema.String),
            deliveredAt: Schema.NullOr(Schema.String),
            outcome: Schema.String,
          }),
        ),
      ),
      toolCalls: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
);

/** The owner's Thread as the chat page reads it: its exchanges with their Approvals, and its reports. */
async function ownerView() {
  const response = await fetch(appUrl(`/api/threads?threadId=${ownerThread}`));
  return decodeThreadView(await response.json());
}

const decodeLoaded = Schema.decodeUnknownSync(
  Schema.Struct({
    interrupts: Schema.NullOr(
      Schema.Struct({
        pending: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            metadata: Schema.Struct({ toolName: Schema.String, why: Schema.Unknown }),
          }),
        ),
      }),
    ),
  }),
);

/** The Approvals the owner's Thread waits on now. */
async function pendingApprovals() {
  const loaded = await (await fetch(appUrl(`/api/chat?threadId=${ownerThread}`))).json();
  return decodeLoaded(loaded).interrupts?.pending ?? [];
}

/** Polls `read` until `done` holds, for up to fifteen seconds of real time. */
async function eventually<A>(read: () => Promise<A>, done: (value: A) => boolean): Promise<A> {
  const until = performance.now() + 15_000;
  for (;;) {
    const value = await read();
    if (done(value) || performance.now() > until) {
      return value;
    }
    await sleep(50);
  }
}

/** The Schedule named `name`, as the owner's Schedules page reads it. */
async function scheduleNamed(name: string) {
  const found = (await schedules()).schedules.find(({ definition }) => definition.name === name);
  if (found === undefined) {
    throw new Error(`No Schedule is named ${name}`);
  }
  return found;
}

const executionsOf = async (scheduleId: string) =>
  (await schedules(`?scheduleId=${scheduleId}`)).executions;

/**
 * Moves the clock to just past the Schedule's next firing, so it is on time,
 * and waits until that firing's execution has ended. If the scheduler read
 * the clock just before the move, a second nudge of half a minute wakes it.
 */
async function fireNext(scheduleId: string) {
  const before = await executionsOf(scheduleId);
  const { nextFiring } = (await schedules()).schedules.find(({ id }) => id === scheduleId)!;
  if (nextFiring === null) {
    throw new Error('The Schedule has no next firing');
  }
  clock.advance(Date.parse(nextFiring) + 1000 - clock.now());
  const started = await eventually(
    () => executionsOf(scheduleId),
    (found) => found.length > before.length,
  );
  if (started.length === before.length) {
    clock.advance(30_000);
  }
  const ended = await eventually(
    () => executionsOf(scheduleId),
    (found) => found.length > before.length && found[0]?.state === 'ended',
  );
  expect(ended).toHaveLength(before.length + 1);
  const [newest] = ended;
  if (newest === undefined) {
    throw new Error('No execution started');
  }
  expect(newest.dueAt).toBe(nextFiring);
  expect(newest.state).toBe('ended');
  expect(newest.catchUp).toBe(false);
  return newest;
}

/** One execution in full, from the owner's Schedules page. */
async function executionDetail(scheduleId: string, executionId: string) {
  const { execution } = await schedules(`?scheduleId=${scheduleId}&executionId=${executionId}`);
  if (execution === null) {
    throw new Error(`No execution ${executionId}`);
  }
  return execution;
}

/** How many reports the owner's Thread holds. */
const reported = async () => (await ownerView()).reports.length;

const scheduledRequests = () => requests.filter(({ channel }) => channel === 'schedule');

/** A scheduled firing that reads the board and the notes, then reports `report`. */
function scriptFiring(report: Reply) {
  scripts.schedule.push(
    {
      calls: [
        { name: 'boards_cards', args: { board: 'Ops' } },
        { name: 'notes_today', args: {} },
      ],
    },
    report,
  );
}

let briefId = '';

test('the owner tells the Agent something to remember, which owner chat then reads', async () => {
  // A brief that does not exist yet has the revision of empty text.
  scripts.owner.push(
    {
      calls: [
        {
          name: 'update_brief',
          args: { brief: 'user', revision: sha256(''), text: ownerBrief },
        },
      ],
    },
    { text: 'Noted.' },
    { text: 'Hello.' },
  );
  await say('Remember: I prefer terse reports, and I live in Oslo.');
  await say('Hello?');

  expect(requests.filter(({ channel }) => channel === 'owner').at(-1)?.system).toContain(
    ownerBrief,
  );
});

test('a direct request that adds no permission creates an active Schedule with no Approval', async () => {
  scripts.owner.push(
    {
      calls: [
        {
          name: 'create_schedule',
          args: {
            name: 'Stretch reminder',
            instructions: 'Remind the owner to stand up and stretch.',
            rule: { kind: 'interval', minutes: 10_080 },
            work: { kind: 'agent' },
          },
        },
      ],
    },
    { text: 'Your weekly stretch reminder is set.' },
  );

  const events = await say('Remind me weekly to stretch. No tools needed.');

  expect(events.at(-1)?.type).toBe('RUN_FINISHED');
  expect(await pendingApprovals()).toEqual([]);
  const created = await scheduleNamed('Stretch reminder');
  expect(created).toMatchObject({
    status: 'active',
    approval: null,
    definition: {
      work: { kind: 'agent' },
      reporting: 'every-result',
      access: { tools: [], history: false, memory: false, ownExecutions: false },
    },
  });
  expect(created.nextFiring).not.toBeNull();
  // Owner chat sees the brief, the Schedule tools and the Connections' tools.
  const ownerRequest = requests.filter(({ channel }) => channel === 'owner').at(-1)!;
  expect(ownerRequest.system).toContain(ownerBrief);
  expect(ownerRequest.tools).toEqual(
    expect.arrayContaining(['create_schedule', 'schedule_history', 'boards_archive_card']),
  );
  const view = await ownerView();
  expect(view.transcript.flatMap(({ approvals }) => approvals ?? [])).toEqual([]);
  expect((await schedules()).schedules).toHaveLength(1);
});

test('a Schedule that needs Connection tools waits for one combined Approval and runs nothing before it', async () => {
  scripts.owner.push({
    calls: [
      {
        name: 'create_schedule',
        args: {
          name: 'Morning brief',
          instructions: firstInstructions,
          rule: { kind: 'interval', minutes: 60 },
          work: { kind: 'agent' },
          access: { tools: ['boards_cards', 'notes_today'] },
          destination: { kind: 'thread', threadId: ownerThread },
        },
      },
    ],
  });

  const events = await say(
    'Every hour, brief me here from the Ops board and today’s notes. Read only.',
  );

  expect(events.at(-1)?.name).toBe(runWaitingNotice);
  const pending = await pendingApprovals();
  expect(pending).toHaveLength(1);
  expect(pending[0]?.metadata).toMatchObject({
    toolName: 'create_schedule',
    why: { source: 'owner-choice', choice: 'schedule' },
  });
  const slip = (await ownerView()).transcript.at(-1)?.approvals?.[0];
  expect(slip?.proposal?.added).toEqual([
    { kind: 'tool', tool: 'boards_cards' },
    { kind: 'tool', tool: 'notes_today' },
  ]);
  expect(slip?.proposal?.scope.access).toEqual({
    tools: ['boards_cards', 'notes_today'],
    history: false,
    memory: false,
    ownExecutions: false,
  });
  briefId = pending[0]?.id ?? '';

  // Three hours pass with the proposal pending: nothing exists to fire.
  const callsBefore = (await deskCalls()).length;
  clock.advance(3 * 60 * minute);
  await sleep(500);
  expect((await schedules()).schedules.map(({ definition }) => definition.name)).toEqual([
    'Stretch reminder',
  ]);
  expect(await deskCalls()).toHaveLength(callsBefore);
  expect(scheduledRequests()).toEqual([]);
});

test('approving the proposal starts the Schedule with exactly the tools the owner saw', async () => {
  scripts.owner.push({ text: 'The morning brief starts within the hour.' });

  const events = await answer(briefId, 'approved');

  expect(events.at(-1)?.type).toBe('RUN_FINISHED');
  const brief = await scheduleNamed('Morning brief');
  expect(brief).toMatchObject({
    status: 'active',
    definition: {
      instructions: firstInstructions,
      rule: { kind: 'interval', minutes: 60 },
      destination: ownerThread,
      reporting: 'every-result',
      access: {
        tools: ['boards_cards', 'notes_today'],
        history: false,
        memory: false,
        ownExecutions: false,
      },
    },
  });
  expect(await executionsOf(brief.id)).toEqual([]);
  expect(await pendingApprovals()).toEqual([]);
});

let firstExecution = '';

test('a firing while the destination waits for the owner runs at once, and its report is delivered once when the Thread is free, without reading again', async () => {
  const brief = await scheduleNamed('Morning brief');
  // The owner's Thread is busy: its Run waits for an Approval the Judge raised.
  scripts.owner.push({
    calls: [{ name: 'boards_archive_card', args: { board: 'Garden', title: 'Plant bulbs' } }],
  });
  scripts.judge.push({ text: '{"verdict":"ask","reason":"Archiving changes the board."}' });
  const busy = await say('Archive the Plant bulbs card.');
  expect(busy.at(-1)?.name).toBe(runWaitingNotice);
  const [archive] = await pendingApprovals();
  expect(archive?.metadata.toolName).toBe('boards_archive_card');

  // The firing tries an ungranted tool and its own history, too.
  scripts.schedule.push(
    {
      calls: [
        { name: 'boards_cards', args: { board: 'Ops' } },
        { name: 'notes_today', args: {} },
        { name: 'boards_archive_card', args: { board: 'Ops', title: 'Rotate keys' } },
        { name: 'schedule_history', args: {} },
      ],
    },
    { text: 'Ops: Release notes is blocked. Notes: call the ferry office.' },
  );
  const callsBefore = await deskCalls();
  const execution = await fireNext(brief.id);
  firstExecution = execution.id;

  // It ran and ended while the Thread waited: the report waits for delivery.
  expect(execution).toMatchObject({ outcome: 'reported', deliveredAt: null });
  expect((await ownerView()).reports).toEqual([]);
  const reads = (await deskCalls()).slice(callsBefore.length);
  expect(reads).toEqual([
    { connection: 'boards', tool: 'cards', args: { board: 'Ops' } },
    { connection: 'notes', tool: 'today', args: {} },
  ]);

  // What the scheduled Agent was offered and sent: granted tools only, no history, no memory.
  const [first, second] = scheduledRequests();
  expect(first?.tools.toSorted()).toEqual(['boards_cards', 'notes_today']);
  expect(first?.system).not.toContain(ownerBrief);
  expect(first?.messages).toEqual([
    { role: 'user', content: expect.stringContaining(firstInstructions) },
  ]);
  expect(first?.raw).not.toContain('Archive the Plant bulbs card');
  expect(first?.raw).not.toContain('Every hour, brief me here');
  const refusals = second?.messages
    .filter(({ role }) => role === 'tool')
    .map(({ content }) => content);
  expect(refusals).toEqual(
    expect.arrayContaining([
      'No tool named boards_archive_card is available.',
      'No tool named schedule_history is available.',
    ]),
  );
  const detail = await executionDetail(brief.id, execution.id);
  expect(detail.toolCalls.map(({ name, outcome }) => [name, outcome])).toEqual([
    ['boards_cards', 'returned'],
    ['notes_today', 'returned'],
    ['boards_archive_card', expect.not.stringMatching(/^returned$/)],
    ['schedule_history', expect.not.stringMatching(/^returned$/)],
  ]);

  // The owner answers; the Thread frees and the saved report is delivered once.
  scripts.owner.push({ text: 'I left the card alone.' });
  const requestsBefore = requests.length;
  await answer(archive?.id ?? '', 'declined');
  const delivered = await eventually(
    () => ownerView(),
    (view) => view.reports.length > 0,
  );
  expect(delivered.reports).toEqual([
    expect.objectContaining({
      scheduleId: brief.id,
      executionId: execution.id,
      author: 'agent',
      text: 'Ops: Release notes is blocked. Notes: call the ferry office.',
    }),
  ]);
  const [after] = await executionsOf(brief.id);
  expect(Date.parse(after?.deliveredAt ?? '')).toBeGreaterThan(Date.parse(after?.endedAt ?? ''));
  // Delivery read nothing again and asked no model.
  await sleep(300);
  expect((await deskCalls()).length).toBe(callsBefore.length + 2);
  expect(
    requests
      .slice(requestsBefore)
      .flatMap(({ channel }) => (channel === 'memory' ? [] : [channel])),
  ).toEqual(['owner']);
  expect((await ownerView()).reports).toHaveLength(1);
});

test('the owner asks in chat why the report was late, and the Agent reads the private log', async () => {
  const brief = await scheduleNamed('Morning brief');
  scripts.owner.push(
    { calls: [{ name: 'schedule_history', args: { scheduleId: brief.id } }] },
    {
      calls: [
        { name: 'schedule_history', args: { scheduleId: brief.id, executionId: firstExecution } },
      ],
    },
    { text: 'It ran on time and waited for your answer about the card before posting.' },
  );

  await say('Why did the last morning brief arrive late?');

  const [listing, detail] = requests
    .filter(({ channel }) => channel === 'owner')
    .slice(-2)
    .map((request) => decodeHistory(request.messages.at(-1)?.content ?? '{}'));
  const [execution] = await executionsOf(brief.id);
  const latest = listing?.executions?.[0];
  expect(latest).toEqual({
    executionId: firstExecution,
    dueAt: execution?.dueAt,
    startedAt: execution?.startedAt,
    endedAt: execution?.endedAt,
    deliveredAt: execution?.deliveredAt,
    outcome: 'reported',
  });
  expect(detail).toMatchObject({
    executionId: firstExecution,
    toolCalls: expect.arrayContaining([
      expect.objectContaining({ name: 'boards_cards', decision: 'allow', outcome: 'returned' }),
    ]),
  });
  // The gap the Agent explains: ended at once, delivered only when the owner answered.
  const due = Date.parse(latest?.dueAt ?? '');
  const ended = Date.parse(latest?.endedAt ?? '');
  expect(ended - due).toBeLessThan(minute);
  expect(Date.parse(latest?.deliveredAt ?? '')).toBeGreaterThan(ended);
});

test('a frequency change through chat takes effect on the same Schedule with no Approval', async () => {
  const before = await scheduleNamed('Morning brief');
  scripts.owner.push(
    {
      calls: [
        {
          name: 'edit_schedule',
          args: { scheduleId: before.id, rule: { kind: 'interval', minutes: 30 } },
        },
      ],
    },
    { text: 'It now runs every half hour.' },
  );

  const events = await say('Make the morning brief every 30 minutes instead.');

  expect(events.at(-1)?.type).toBe('RUN_FINISHED');
  expect(await pendingApprovals()).toEqual([]);
  const after = await scheduleNamed('Morning brief');
  expect(after.id).toBe(before.id);
  expect(after.revision).not.toBe(before.revision);
  expect(after.definition).toEqual({
    ...before.definition,
    rule: expect.objectContaining({ kind: 'interval', minutes: 30 }),
  });
  const nextAt = Date.parse(after.nextFiring!);
  expect(nextAt - clock.now()).toBeLessThanOrEqual(30 * minute);
  expect(nextAt - clock.now()).toBeGreaterThan(29 * minute);

  scriptFiring({ text: 'Ops: Release notes is still blocked.' });
  const execution = await fireNext(after.id);
  expect(execution.outcome).toBe('reported');
  const delivered = await eventually(
    () => ownerView(),
    (view) => view.reports.length === 2,
  );
  expect(delivered.reports).toHaveLength(2);
  expect(delivered.reports.at(-1)?.executionId).toBe(execution.id);
  const owned = delivered.transcript.flatMap(({ approvals }) => approvals ?? []);
  expect(owned.map(({ toolName }) => toolName)).toEqual(['create_schedule', 'boards_archive_card']);
});

test('reporting only findings and failures keeps an explicit quiet success private and posts unclear results, findings and failures', async () => {
  const brief = await scheduleNamed('Morning brief');
  scripts.owner.push(
    {
      calls: [
        {
          name: 'edit_schedule',
          args: { scheduleId: brief.id, reporting: 'findings-and-failures' },
        },
      ],
    },
    { text: 'I will only post findings and failures.' },
  );
  await say('Only tell me when something needs attention or fails.');
  expect(await pendingApprovals()).toEqual([]);
  expect((await scheduleNamed('Morning brief')).definition.reporting).toBe('findings-and-failures');
  const posted = await reported();

  // An explicit quiet success: recorded privately, nothing posted.
  scriptFiring({ text: nothingToReportMarker });
  const quiet = await fireNext(brief.id);
  expect(scheduledRequests().at(-2)?.messages[0]?.content).toContain(
    `reply with exactly ${nothingToReportMarker}`,
  );
  expect(quiet).toMatchObject({ outcome: 'quiet', finding: false });
  await sleep(300);
  expect(await reported()).toBe(posted);
  expect((await executionDetail(brief.id, quiet.id)).replies).toEqual([nothingToReportMarker]);

  // An unclear success is posted.
  scriptFiring({ text: 'Not sure: the Ops board looks the same, but a note mentions the ferry.' });
  const unclear = await fireNext(brief.id);
  expect(unclear.outcome).toBe('reported');
  expect(await eventually(reported, (count) => count === posted + 1)).toBe(posted + 1);

  // A finding is posted.
  scriptFiring({ text: 'Finding: Release notes has been blocked for three firings.' });
  const finding = await fireNext(brief.id);
  expect(finding.outcome).toBe('reported');
  expect(await eventually(reported, (count) => count === posted + 2)).toBe(posted + 2);

  // A failure is posted: the model refuses the firing's request.
  scripts.schedule.push({ status: 400 });
  const failure = await fireNext(brief.id);
  expect(failure.outcome).toBe('failed');
  const view = await eventually(
    () => ownerView(),
    (found) => found.reports.length === posted + 3,
  );
  expect(
    view.reports.slice(posted).map(({ executionId, author }) => [executionId, author]),
  ).toEqual([
    [unclear.id, 'agent'],
    [finding.id, 'agent'],
    [failure.id, 'scheduler'],
  ]);
  expect(view.reports.at(-1)?.text).toMatch(/^This execution failed: /);
  expect(view.reports.map(({ executionId }) => executionId)).not.toContain(quiet.id);
});

test('restoring every result through chat posts even a quiet result', async () => {
  const brief = await scheduleNamed('Morning brief');
  scripts.owner.push(
    {
      calls: [{ name: 'edit_schedule', args: { scheduleId: brief.id, reporting: 'every-result' } }],
    },
    { text: 'Every result is posted again.' },
  );
  await say('Go back to posting every result.');
  expect(await pendingApprovals()).toEqual([]);
  const posted = (await ownerView()).reports.length;

  scriptFiring({ text: nothingToReportMarker });
  const execution = await fireNext(brief.id);

  expect(execution).toMatchObject({ outcome: 'reported', finding: false });
  const view = await eventually(
    () => ownerView(),
    (found) => found.reports.length === posted + 1,
  );
  expect(view.reports.at(-1)).toMatchObject({
    executionId: execution.id,
    text: 'Nothing to report.',
  });
});

test('an instruction change through chat drives the next firing of the same Schedule', async () => {
  const before = await scheduleNamed('Morning brief');
  scripts.owner.push(
    {
      calls: [
        {
          name: 'edit_schedule',
          args: { scheduleId: before.id, instructions: secondInstructions },
        },
      ],
    },
    { text: 'From the next run it reads only the Ops board.' },
  );
  await say('Change the brief: only the Ops board, and lead with the count of blocked cards.');
  expect(await pendingApprovals()).toEqual([]);
  const after = await scheduleNamed('Morning brief');
  expect(after).toMatchObject({ id: before.id, approval: null });
  expect(after.definition).toEqual({ ...before.definition, instructions: secondInstructions });

  await writeDesk({
    boards: {
      Ops: [
        { title: 'Rotate keys', status: 'blocked' },
        { title: 'Release notes', status: 'blocked' },
      ],
    },
    notes: ['Nothing new'],
  });
  scripts.schedule.push(
    { calls: [{ name: 'boards_cards', args: { board: 'Ops' } }] },
    { text: '2 blocked cards on Ops: Rotate keys, Release notes.' },
  );
  const callsBefore = (await deskCalls()).length;
  const execution = await fireNext(after.id);

  const [input, result] = scheduledRequests().slice(-2);
  expect(input?.messages[0]?.content).toContain(secondInstructions);
  expect(input?.messages[0]?.content).not.toContain(firstInstructions);
  expect(result?.messages.at(-1)?.content).toBe(
    'Board Ops: Rotate keys (blocked); Release notes (blocked).',
  );
  expect((await deskCalls()).slice(callsBefore)).toEqual([
    { connection: 'boards', tool: 'cards', args: { board: 'Ops' } },
  ]);
  const view = await eventually(
    () => ownerView(),
    (found) => found.reports.some(({ executionId }) => executionId === execution.id),
  );
  const report = view.reports.find(({ executionId }) => executionId === execution.id)!;
  // Assessed against the new instructions: leads with the blocked count from the Ops board only.
  expect(report.text).toMatch(/^2 blocked cards on Ops/);
});

test('setup needed only owner chat and Approvals: the configuration is untouched and every model request was scripted', async () => {
  expect(await readFile(configFile, 'utf8')).toBe(configBefore);
  expect(unscripted).toEqual([]);
  expect(scripts).toEqual({ owner: [], schedule: [], judge: [] });
  const all = await schedules();
  expect(all.schedules.map(({ definition }) => definition.name).toSorted()).toEqual([
    'Morning brief',
    'Stretch reminder',
  ]);
  // Every change to the morning brief kept one Schedule.
  const brief = await scheduleNamed('Morning brief');
  expect((await executionsOf(brief.id)).length).toBe(8);
  const stretch = await scheduleNamed('Stretch reminder');
  expect(await executionsOf(stretch.id)).toEqual([]);
});
