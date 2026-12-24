import { Effect, Exit } from 'effect';
import { expect, test } from 'vite-plus/test';
import { decodeStoredEvent, encodeEventPayload } from '../src/thread-store/events.ts';

const inForceJson =
  '{"sections":{"identity":"e1","instructions":"e2","model":"e3","phrases":"e4"},"model":{"provider":"Default","model":"test-model"},"serverVersion":"0.0.0"}';

const policyTableJson = String.raw`{"rules":[{"rule":1,"principal":{"match":"named","kind":"caller","name":"ci"},"tool":{"match":"named","name":"delete_prod"},"workspace":"home","outcome":"deny"},{"rule":3,"principal":{"match":"any"},"tool":{"match":"class","toolClass":"consequential"},"workspace":null,"outcome":"review"}],"unreadable":[{"rule":2,"problem":"has no outcome: write allow, review, ask or deny","written":"{\"toolClass\":\"read\"}"},{"rule":null,"problem":"has the field \"rule\", which the policy section does not take","written":"{}"}],"defaults":[{"row":"owner-read","principal":{"match":"kind","kind":"owner"},"tool":{"match":"class","toolClass":"read"},"outcome":"allow"},{"row":"any-other","principal":{"match":"any"},"tool":{"match":"any"},"outcome":"ask"}]}`;

// One stored sample of every event type and version the store has written.
// These rows are literal: they stand for data already in someone's log, so a
// schema change that stops decoding one of them breaks the log.
const storedSamples: ReadonlyArray<{
  readonly type: string;
  readonly version: number;
  readonly payload: string;
  /** The current event the row decodes to, when an upgrade changes it. */
  readonly decoded?: unknown;
}> = [
  {
    type: 'TopicCreated',
    version: 1,
    payload: '{"_tag":"TopicCreated","agentId":"Odin","topicId":"fleet","name":"Fleet"}',
  },
  {
    type: 'TopicRenamed',
    version: 1,
    payload: '{"_tag":"TopicRenamed","agentId":"Odin","topicId":"fleet","name":"Servers"}',
  },
  {
    type: 'TopicRemoved',
    version: 1,
    payload: '{"_tag":"TopicRemoved","agentId":"Odin","topicId":"fleet"}',
  },
  {
    type: 'ThreadMoved',
    version: 1,
    payload: '{"_tag":"ThreadMoved","threadId":"t1","topicId":null}',
    // The log cannot tell whose move a version 1 event was.
    decoded: { _tag: 'ThreadMoved', threadId: 't1', topicId: null, source: 'earlier' },
  },
  {
    type: 'ThreadMoved',
    version: 2,
    payload: '{"_tag":"ThreadMoved","threadId":"t1","topicId":"fleet","source":"owner"}',
  },
  {
    type: 'ThreadPinSet',
    version: 1,
    payload: '{"_tag":"ThreadPinSet","threadId":"t1","pinned":true}',
  },
  {
    type: 'ThreadSettled',
    version: 1,
    payload: '{"_tag":"ThreadSettled","threadId":"t1"}',
  },
  {
    type: 'ThreadSettled',
    version: 2,
    payload: '{"_tag":"ThreadSettled","threadId":"t1","runId":"r1"}',
  },
  {
    type: 'ThreadReturned',
    version: 1,
    payload: '{"_tag":"ThreadReturned","threadId":"t1"}',
  },
  {
    type: 'ThreadRenamed',
    version: 1,
    payload:
      '{"_tag":"ThreadRenamed","threadId":"t1","principal":{"kind":"owner"},"title":"Ferry plans"}',
    // Only the Agent's Run renamed a Thread before version 2.
    decoded: {
      _tag: 'ThreadRenamed',
      threadId: 't1',
      principal: { kind: 'owner' },
      title: 'Ferry plans',
      source: 'agent',
    },
  },
  {
    type: 'ThreadRenamed',
    version: 2,
    payload:
      '{"_tag":"ThreadRenamed","threadId":"t1","principal":{"kind":"owner"},"title":"Ferry plans","source":"owner"}',
  },
  {
    type: 'AgentSectionSaved',
    version: 1,
    payload:
      '{"_tag":"AgentSectionSaved","agentId":"Odin","section":{"kind":"instructions","value":"Be direct."}}',
  },
  {
    type: 'AgentConfigured',
    version: 1,
    payload:
      '{"_tag":"AgentConfigured","name":"Odin","instructions":"Be brief.","model":{"provider":"openai-compatible","baseURL":"https://models.example/v1","model":"m","apiKeyEnv":"KEY"}}',
  },
  {
    type: 'ThreadOpened',
    version: 1,
    payload: '{"_tag":"ThreadOpened","threadId":"t1","agentName":"Odin"}',
  },
  {
    type: 'InputReceived',
    version: 1,
    payload:
      '{"_tag":"InputReceived","threadId":"t1","inputId":"i1","principal":{"kind":"owner"},"input":{"kind":"chat","text":"Hello?"}}',
    // Version 1 had no attachments.
    decoded: {
      _tag: 'InputReceived',
      threadId: 't1',
      inputId: 'i1',
      principal: { kind: 'owner' },
      input: { kind: 'chat', text: 'Hello?', attachments: [] },
    },
  },
  {
    type: 'InputReceived',
    version: 2,
    payload: `{"_tag":"InputReceived","threadId":"t1","inputId":"i2","principal":{"kind":"owner"},"input":{"kind":"chat","text":"","attachments":[{"id":"${'ab'.repeat(32)}","name":"shot.png","contentType":"image/png","size":2048},{"id":"${'cd'.repeat(32)}","name":"cliproxy.log","contentType":"text/plain; charset=utf-8","size":12}]}}`,
  },
  {
    type: 'RunStarted',
    version: 1,
    payload: '{"_tag":"RunStarted","threadId":"t1","runId":"r1","inputId":"i1"}',
    // Version 1 recorded nothing about what was in force.
    decoded: { _tag: 'RunStarted', threadId: 't1', runId: 'r1', inputId: 'i1', inForce: null },
  },
  {
    type: 'RunStarted',
    version: 2,
    payload: `{"_tag":"RunStarted","threadId":"t1","runId":"r1","inputId":"i1","inForce":${inForceJson}}`,
  },
  {
    type: 'ThreadCompacted',
    version: 1,
    payload:
      '{"_tag":"ThreadCompacted","threadId":"t1","runId":"r2","through":4,"next":7,"summary":"Sent.","modelCallId":"c1"}',
  },
  {
    type: 'AssistantMessageRecorded',
    version: 1,
    payload:
      '{"_tag":"AssistantMessageRecorded","threadId":"t1","runId":"r1","messageId":"m1","text":"Hi."}',
    // Version 1 was recorded with Run completed, after the Run's one model call.
    decoded: {
      _tag: 'AssistantMessageRecorded',
      threadId: 't1',
      runId: 'r1',
      step: 1,
      modelCallId: null,
      messageId: 'm1',
      text: 'Hi.',
      toolCalls: [],
    },
  },
  {
    type: 'AssistantMessageRecorded',
    version: 2,
    payload:
      '{"_tag":"AssistantMessageRecorded","threadId":"t1","runId":"r1","step":1,"modelCallId":"c1","messageId":"m1","text":"Hi."}',
    // Version 2 was recorded before the Agent called tools.
    decoded: {
      _tag: 'AssistantMessageRecorded',
      threadId: 't1',
      runId: 'r1',
      step: 1,
      modelCallId: 'c1',
      messageId: 'm1',
      text: 'Hi.',
      toolCalls: [],
    },
  },
  {
    type: 'AssistantMessageRecorded',
    version: 3,
    payload: String.raw`{"_tag":"AssistantMessageRecorded","threadId":"t1","runId":"r1","step":1,"modelCallId":"c1","messageId":"m1","text":"","toolCalls":[{"id":"call-1","name":"lookup","arguments":"{\"word\":\"odin\"}"}]}`,
  },
  {
    type: 'ToolCallStarted',
    version: 1,
    payload: String.raw`{"_tag":"ToolCallStarted","threadId":"t1","runId":"r1","step":2,"toolCallId":"call-1","name":"lookup","toolClass":"read","principal":{"kind":"owner"},"arguments":"{\"word\":\"odin\"}"}`,
  },
  {
    type: 'ToolCallEnded',
    version: 1,
    payload: String.raw`{"_tag":"ToolCallEnded","threadId":"t1","runId":"r1","step":3,"toolCallId":"call-1","outcome":"returned","content":"{\"found\":true}","durationMs":12}`,

    // No tool said it had nothing to report before version 3.
    decoded: {
      ...JSON.parse(
        String.raw`{"_tag":"ToolCallEnded","threadId":"t1","runId":"r1","step":3,"toolCallId":"call-1","outcome":"returned","content":"{\"found\":true}","durationMs":12}`,
      ),
      nothingToReport: false,
    },
  },
  {
    type: 'ToolCallEnded',
    version: 2,
    payload:
      '{"_tag":"ToolCallEnded","threadId":"t1","runId":"r1","step":2,"toolCallId":"call-1","outcome":"refused","content":"The Policy denies this tool call, so Odin did not run it.","durationMs":null}',

    decoded: {
      ...JSON.parse(
        '{"_tag":"ToolCallEnded","threadId":"t1","runId":"r1","step":2,"toolCallId":"call-1","outcome":"refused","content":"The Policy denies this tool call, so Odin did not run it.","durationMs":null}',
      ),
      nothingToReport: false,
    },
  },
  {
    type: 'ToolCallEnded',
    version: 3,
    payload:
      '{"_tag":"ToolCallEnded","threadId":"x1","runId":"r9","step":2,"toolCallId":"call-1","outcome":"returned","content":"No disks over 80%.","durationMs":40,"nothingToReport":true}',
  },
  {
    type: 'ToolCallDecided',
    version: 1,
    payload:
      '{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-1","toolClass":"consequential","principal":{"kind":"owner"},"outcome":"ask","rule":{"source":"default","row":"owner-consequential"},"tableId":"p1","raisedForUnreadableRule":true}',
    // No tool had a check of the owner's choices before version 2.
    decoded: {
      ...JSON.parse(
        '{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-1","toolClass":"consequential","principal":{"kind":"owner"},"outcome":"ask","rule":{"source":"default","row":"owner-consequential"},"tableId":"p1","raisedForUnreadableRule":true}',
      ),
      ownerChoice: null,
      advanceApproval: null,
    },
  },
  {
    type: 'ToolCallDecided',
    version: 2,
    payload:
      '{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-1","toolClass":"reversible-scoped","principal":{"kind":"owner"},"outcome":"ask","rule":{"source":"default","row":"owner-reversible-scoped"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":{"choice":"topic","value":null,"byOwner":true,"raised":true}}',
    decoded: {
      ...JSON.parse(
        '{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-1","toolClass":"reversible-scoped","principal":{"kind":"owner"},"outcome":"ask","rule":{"source":"default","row":"owner-reversible-scoped"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":{"choice":"topic","value":null,"byOwner":true,"raised":true}}',
      ),
      advanceApproval: null,
    },
  },
  {
    type: 'ToolCallDecided',
    version: 2,
    payload:
      '{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-2","toolClass":"reversible-scoped","principal":{"kind":"owner"},"outcome":"allow","rule":{"source":"default","row":"owner-reversible-scoped"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":null}',
    decoded: {
      ...JSON.parse(
        '{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-2","toolClass":"reversible-scoped","principal":{"kind":"owner"},"outcome":"allow","rule":{"source":"default","row":"owner-reversible-scoped"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":null}',
      ),
      advanceApproval: null,
    },
  },
  {
    type: 'ToolCallDecided',
    version: 3,
    payload:
      '{"_tag":"ToolCallDecided","threadId":"x1","runId":"r9","toolCallId":"call-1","toolClass":"consequential","principal":{"kind":"schedule","scheduleId":"disk-check"},"outcome":"allow","rule":{"source":"default","row":"schedule-consequential"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":null,"advanceApproval":{"tool":"fleet_prune","arguments":{"days":7},"version":"2"}}',
  },
  {
    type: 'ToolCallDecided',
    version: 4,
    payload: String.raw`{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-4","toolClass":"reversible-scoped","principal":{"kind":"owner"},"outcome":"ask","rule":{"source":"default","row":"owner-reversible-scoped"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":{"choice":"schedule","value":"{\"revision\":null}","raised":true},"advanceApproval":null}`,
  },
  {
    type: 'ToolCallStarted',
    version: 2,
    payload: String.raw`{"_tag":"ToolCallStarted","threadId":"x1","runId":"r9","step":2,"toolCallId":"call-1","name":"fleet_prune","toolClass":"consequential","principal":{"kind":"schedule","scheduleId":"disk-check"},"arguments":"{\"days\":7}"}`,
  },
  {
    type: 'InputReceived',
    version: 3,
    payload:
      '{"_tag":"InputReceived","threadId":"x1","inputId":"x1-firing","principal":{"kind":"schedule","scheduleId":"disk-check"},"input":{"kind":"firing","text":"Check the disks.","attachments":[]}}',
  },
  {
    type: 'InputReceived',
    version: 4,
    payload:
      '{"_tag":"InputReceived","threadId":"t2","inputId":"i7","principal":{"kind":"caller","name":"norn on asgard"},"input":{"kind":"request","requestId":"q1","text":"Which tasks are blocked?","attachments":[]}}',
  },
  {
    type: 'ThreadRenamed',
    version: 3,
    payload:
      '{"_tag":"ThreadRenamed","threadId":"t2","principal":{"kind":"caller","name":"norn on asgard"},"title":"Blocked tasks","source":"agent"}',
  },
  {
    type: 'ToolCallDecided',
    version: 5,
    payload:
      '{"_tag":"ToolCallDecided","threadId":"t2","runId":"r7","toolCallId":"call-7","toolClass":"read","principal":{"kind":"caller","name":"norn on asgard"},"outcome":"allow","rule":{"source":"default","row":"any-read"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":null,"advanceApproval":null}',
  },
  {
    type: 'ToolCallStarted',
    version: 3,
    payload:
      '{"_tag":"ToolCallStarted","threadId":"t2","runId":"r7","step":2,"toolCallId":"call-7","name":"list_threads","toolClass":"read","principal":{"kind":"caller","name":"norn on asgard"},"arguments":"{}"}',
  },
  {
    type: 'ScheduleCreated',
    version: 1,
    payload:
      '{"_tag":"ScheduleCreated","scheduleId":"disk-check","agentName":"Odin","definition":{"name":"Disk check","instructions":"Check the disks.","rule":{"kind":"cron","expression":"30 2 * * *","timeZone":"Europe/Berlin"},"work":{"kind":"action","action":{"tool":"fleet_prune","arguments":{"days":7}},"report":"direct"},"reporting":"every-result","maxActive":1,"missed":"latest","destination":"t1","access":{"tools":[],"history":false,"memory":false,"ownExecutions":false}},"active":true,"from":"2027-01-04T06:00:00.000Z"}',
  },
  {
    type: 'ScheduleEdited',
    version: 1,
    payload:
      '{"_tag":"ScheduleEdited","scheduleId":"disk-check","definition":{"name":"Disk check","instructions":"Check the disks.","rule":{"kind":"calendar","timeZone":"Europe/Berlin","at":["07:00"],"on":{"kind":"weekdays","days":[1,2,3,4,5]}},"work":{"kind":"agent"},"reporting":"findings-and-failures","maxActive":3,"missed":"replay","destination":"t2","access":{"tools":["fleet_df"],"history":true,"memory":true,"ownExecutions":true}},"from":null}',
  },
  {
    type: 'SchedulePaused',
    version: 1,
    payload: '{"_tag":"SchedulePaused","scheduleId":"disk-check"}',
  },
  {
    type: 'ScheduleResumed',
    version: 1,
    payload:
      '{"_tag":"ScheduleResumed","scheduleId":"disk-check","from":"2027-01-05T06:00:00.000Z"}',
  },
  {
    type: 'ScheduleDeleted',
    version: 1,
    payload: '{"_tag":"ScheduleDeleted","scheduleId":"disk-check"}',
  },
  {
    type: 'CallerPaired',
    version: 1,
    payload:
      '{"_tag":"CallerPaired","callerName":"mimir on asgard","keyHash":"9f2c","tools":["search_history"]}',
  },
  {
    type: 'CallerToolsChanged',
    version: 1,
    payload:
      '{"_tag":"CallerToolsChanged","callerName":"mimir on asgard","tools":["search_history","read_brief"]}',
  },
  {
    type: 'CallerKeyRevoked',
    version: 1,
    payload: '{"_tag":"CallerKeyRevoked","callerName":"mimir on asgard"}',
  },
  {
    type: 'DirectCallDecided',
    version: 1,
    payload: String.raw`{"_tag":"DirectCallDecided","callerName":"mimir on asgard","callId":"c1","tool":"search_history","toolClass":"read","arguments":"{\"query\":\"boat\"}","outcome":"allow","rule":{"source":"default","row":"any-read"},"tableId":"p1","raisedForUnreadableRule":false}`,
  },
  {
    type: 'DirectCallEnded',
    version: 1,
    payload:
      '{"_tag":"DirectCallEnded","callerName":"mimir on asgard","callId":"c1","outcome":"returned","content":"In the shed.","durationMs":12}',
  },
  {
    type: 'AdvanceApprovalGranted',
    version: 1,
    payload:
      '{"_tag":"AdvanceApprovalGranted","scheduleId":"disk-check","approval":{"tool":"fleet_prune","arguments":{"days":7},"version":"2"}}',
  },
  {
    type: 'AdvanceApprovalRevoked',
    version: 1,
    payload: '{"_tag":"AdvanceApprovalRevoked","scheduleId":"disk-check"}',
  },
  {
    type: 'FiringsSkipped',
    version: 1,
    payload:
      '{"_tag":"FiringsSkipped","scheduleId":"disk-check","dueAts":["2027-01-04T07:30:00.000Z"]}',
  },
  {
    type: 'ExecutionStarted',
    version: 1,
    payload:
      '{"_tag":"ExecutionStarted","scheduleId":"disk-check","executionId":"x1","dueAt":"2027-01-04T09:00:00.000Z","catchUp":true,"destination":"t1","snapshot":12,"scope":{"definition":{"name":"Disk check","instructions":"Check the disks.","rule":{"kind":"interval","minutes":90,"from":"2027-01-04T06:00:00.000Z"},"work":{"kind":"agent"},"reporting":"every-result","maxActive":1,"missed":"latest","destination":"t1","access":{"tools":[],"history":true,"memory":false,"ownExecutions":false}},"approval":null}}',
  },
  {
    type: 'ExecutionEnded',
    version: 1,
    payload:
      '{"_tag":"ExecutionEnded","scheduleId":"disk-check","executionId":"x1","outcome":"reported","report":{"text":"/var is 91% full.","author":"scheduler"}}',
  },
  {
    type: 'ReportDelivered',
    version: 1,
    payload:
      '{"_tag":"ReportDelivered","threadId":"t1","scheduleId":"disk-check","executionId":"x1","scheduleName":"Disk check","report":{"text":"/var is 91% full.","author":"scheduler"}}',
  },
  {
    type: 'PolicyTableRecorded',
    version: 1,
    payload: `{"_tag":"PolicyTableRecorded","tableId":"p1","table":${policyTableJson}}`,
    // Before the Policy page, only the configuration file set up the table.
    decoded: {
      _tag: 'PolicyTableRecorded',
      tableId: 'p1',
      table: JSON.parse(policyTableJson),
      source: 'file',
    },
  },
  {
    type: 'PolicyTableRecorded',
    version: 2,
    payload: `{"_tag":"PolicyTableRecorded","tableId":"p1","table":${policyTableJson},"source":"owner"}`,
  },
  {
    type: 'RunContinued',
    version: 1,
    payload: `{"_tag":"RunContinued","threadId":"t1","runId":"r1","step":0,"liveOutputId":"o2","inForce":${inForceJson}}`,
    // Before a Run could wait, only a restart continued one.
    decoded: {
      _tag: 'RunContinued',
      threadId: 't1',
      runId: 'r1',
      step: 0,
      liveOutputId: 'o2',
      inForce: JSON.parse(inForceJson),
      cause: 'restart',
    },
  },
  {
    type: 'RunContinued',
    version: 2,
    payload: `{"_tag":"RunContinued","threadId":"t1","runId":"r1","step":4,"liveOutputId":"o3","inForce":${inForceJson},"cause":"answer"}`,
  },
  {
    type: 'ApprovalRequested',
    version: 1,
    payload:
      '{"_tag":"ApprovalRequested","threadId":"t1","runId":"r1","approvalId":"a1","toolCallId":"call-1","toolName":"send_note","text":{"request":"Send the note “hi”?","approve":"Send it","deny":"Don’t send it"},"why":{"source":"policy","rule":{"source":"file","rule":1},"raisedForUnreadableRule":false}}',
  },
  {
    type: 'ApprovalRequested',
    version: 1,
    payload:
      '{"_tag":"ApprovalRequested","threadId":"t1","runId":"r1","approvalId":"a2","toolCallId":"call-2","toolName":"send_note","text":{"request":"Send the note “bye”?","approve":"Send it","deny":"Don’t send it"},"why":{"source":"judge","reason":"The note names a stranger."}}',
  },
  {
    type: 'ApprovalRequested',
    version: 2,
    payload:
      '{"_tag":"ApprovalRequested","threadId":"t1","runId":"r1","approvalId":"a3","toolCallId":"call-3","toolName":"rename_thread","text":{"request":"Rename this Thread to “Fleet restart plan”? You titled it “Restart valhalla Saturday”.","approve":"Rename it","deny":"Keep the title"},"why":{"source":"owner-choice","choice":"title"}}',
  },
  {
    type: 'ApprovalRequested',
    version: 3,
    payload:
      '{"_tag":"ApprovalRequested","threadId":"t1","runId":"r1","approvalId":"a4","toolCallId":"call-4","toolName":"create_schedule","text":{"request":"Start Disk check?","approve":"Approve and start","deny":"Decline"},"why":{"source":"owner-choice","choice":"schedule"}}',
  },
  {
    type: 'RunWaiting',
    version: 1,
    payload: '{"_tag":"RunWaiting","threadId":"t1","runId":"r1"}',
  },
  {
    type: 'ApprovalAnswered',
    version: 1,
    payload:
      '{"_tag":"ApprovalAnswered","threadId":"t1","runId":"r1","step":4,"approvalId":"a1","toolCallId":"call-1","answer":"approved","principal":{"kind":"owner"},"waitedMs":4200}',
  },
  {
    type: 'JudgeVerdictRecorded',
    version: 1,
    payload:
      '{"_tag":"JudgeVerdictRecorded","threadId":"t1","runId":"r1","toolCallId":"call-2","verdict":"ask","reason":"The Judge could not be read: it did not answer within 30 seconds.","failure":"timeout","modelCallId":"judge-1"}',
  },
  {
    type: 'RunCompleted',
    version: 1,
    payload: '{"_tag":"RunCompleted","threadId":"t1","runId":"r1"}',
  },
  {
    type: 'RunStopped',
    version: 1,
    payload: '{"_tag":"RunStopped","threadId":"t1","runId":"r1","principal":{"kind":"owner"}}',
  },
  {
    type: 'RunFailed',
    version: 1,
    payload: '{"_tag":"RunFailed","threadId":"t1","runId":"r1","reason":"The model failed."}',
  },
];

test.each(storedSamples)('decodes stored $type version $version', ({ decoded, ...sample }) => {
  const event = Effect.runSync(decodeStoredEvent({ sequence: 1, ...sample }));

  expect(event._tag).toBe(sample.type);
  expect(event).toEqual(decoded ?? JSON.parse(sample.payload));
});

test('a new Input is written at version 4 with its attachments', () => {
  const event = {
    _tag: 'InputReceived',
    threadId: 't1',
    inputId: 'i1',
    principal: { kind: 'owner' },
    input: {
      kind: 'chat',
      text: 'See this.',
      attachments: [{ id: 'ab'.repeat(32), name: 'a.png', contentType: 'image/png', size: 9 }],
    },
  } as const;
  const stored = encodeEventPayload(event);

  expect(stored.version).toBe(4);
  expect(Effect.runSync(decodeStoredEvent({ sequence: 1, ...stored }))).toEqual(event);
});

test('a tool call ended at version 1 cannot have been refused', () => {
  const exit = Effect.runSyncExit(
    decodeStoredEvent({
      sequence: 4,
      type: 'ToolCallEnded',
      version: 1,
      payload:
        '{"_tag":"ToolCallEnded","threadId":"t1","runId":"r1","step":2,"toolCallId":"call-1","outcome":"refused","content":"","durationMs":null}',
    }),
  );

  expect(Exit.isFailure(exit)).toBe(true);
});

test('an Approval requested at version 1 cannot have asked for the owner’s choice', () => {
  const exit = Effect.runSyncExit(
    decodeStoredEvent({
      sequence: 5,
      type: 'ApprovalRequested',
      version: 1,
      payload:
        '{"_tag":"ApprovalRequested","threadId":"t1","runId":"r1","approvalId":"a3","toolCallId":"call-3","toolName":"rename_thread","text":{"request":"Rename?","approve":"Rename it","deny":"Keep the title"},"why":{"source":"owner-choice","choice":"title"}}',
    }),
  );

  expect(Exit.isFailure(exit)).toBe(true);
});

test('a move and a rename are written with their source', () => {
  const moved = { _tag: 'ThreadMoved', threadId: 't1', topicId: null, source: 'agent' } as const;
  const renamed = {
    _tag: 'ThreadRenamed',
    threadId: 't1',
    principal: { kind: 'owner' },
    title: 'Ferry plans',
    source: 'owner',
  } as const;

  for (const [event, version] of [
    [moved, 2],
    [renamed, 3],
  ] as const) {
    const stored = encodeEventPayload(event);
    expect(stored.version).toBe(version);
    expect(Effect.runSync(decodeStoredEvent({ sequence: 1, ...stored }))).toEqual(event);
  }
});

test('refuses a version it has no decoder for', () => {
  const exit = Effect.runSyncExit(
    decodeStoredEvent({ sequence: 7, type: 'RunCompleted', version: 2, payload: '{}' }),
  );

  expect(exit).toEqual(
    Exit.fail(
      expect.objectContaining({
        sequence: 7,
        message: 'No decoder for event RunCompleted version 2',
      }),
    ),
  );
});

test('refuses a payload that does not match its stored type', () => {
  const exit = Effect.runSyncExit(
    decodeStoredEvent({
      sequence: 3,
      type: 'RunFailed',
      version: 1,
      payload: '{"_tag":"RunCompleted","threadId":"t1","runId":"r1"}',
    }),
  );

  expect(Exit.isFailure(exit)).toBe(true);
});

test('upgrading a saved Identity discards only the old color and requires the original shape', () => {
  const row = {
    sequence: 8,
    type: 'AgentSectionSaved',
    version: 1,
    payload:
      '{"_tag":"AgentSectionSaved","agentId":"Odin","section":{"kind":"identity","value":{"name":"Mira","avatar":"old.svg","image":"data:image/png;base64,AA==","color":"#123456"}}}',
  };
  const upgraded = Effect.runSync(decodeStoredEvent(row));
  expect(upgraded).toEqual({
    _tag: 'AgentSectionSaved',
    agentId: 'Odin',
    section: {
      kind: 'identity',
      value: { name: 'Mira', avatar: 'old.svg', image: 'data:image/png;base64,AA==' },
    },
  });
  const current = { ...row, payload: JSON.stringify(upgraded) };
  expect(Exit.isFailure(Effect.runSyncExit(decodeStoredEvent(current)))).toBe(true);
  expect(Effect.runSync(decodeStoredEvent({ ...current, version: 2 }))).toEqual(upgraded);
});

test('a decision and an Approval of version 3 and 2 cannot carry a Schedule’s check', () => {
  for (const [type, version, payload] of [
    [
      'ToolCallDecided',
      3,
      '{"_tag":"ToolCallDecided","threadId":"t1","runId":"r1","toolCallId":"call-4","toolClass":"reversible-scoped","principal":{"kind":"owner"},"outcome":"ask","rule":{"source":"default","row":"owner-reversible-scoped"},"tableId":"p1","raisedForUnreadableRule":false,"ownerChoice":{"choice":"schedule","value":"{}","raised":true},"advanceApproval":null}',
    ],
    [
      'ApprovalRequested',
      2,
      '{"_tag":"ApprovalRequested","threadId":"t1","runId":"r1","approvalId":"a4","toolCallId":"call-4","toolName":"create_schedule","text":{"request":"Start?","approve":"Start","deny":"Decline"},"why":{"source":"owner-choice","choice":"schedule"}}',
    ],
  ] as const) {
    const exit = Effect.runSyncExit(decodeStoredEvent({ sequence: 9, type, version, payload }));
    expect(Exit.isFailure(exit)).toBe(true);
  }
});
