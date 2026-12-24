import { Result } from 'effect';
import { describe, expect, test } from 'vite-plus/test';
import {
  cutOffTwiceReason,
  decide,
  emptyDecisionState,
  toolCallCutOff,
  toolCallNotRun,
  toolCallRetired,
} from '../src/thread-store/decider.ts';
import type {
  AgentRecord,
  ApprovalState,
  Command,
  DecisionState,
  RunRecord,
  ToolCallRecord,
} from '../src/thread-store/decider.ts';
import type { OdinEvent, PolicyOutcome } from '../src/thread-store/events.ts';
import { defaultPolicy } from '../src/policy.ts';
import { inForce } from './fixtures/store-commands.ts';

const agent: AgentRecord = {
  name: 'Odin',
  instructions: 'You are Odin. Answer briefly.',
  model: {
    provider: 'openai-compatible',
    baseURL: 'https://models.example/v1',
    model: 'test-model',
    apiKeyEnv: 'TEST_KEY',
  },
};

const owner = { kind: 'owner' } as const;

/** A state holding the Agent, Thread t1, Input i1, and, when given, Run r1. */
function stateWith({ run }: { readonly run?: RunRecord } = {}): DecisionState {
  return {
    ...emptyDecisionState,
    agents: new Map([[agent.name, agent]]),
    threads: new Map([['t1', { id: 't1', agentName: agent.name }]]),
    inputs: new Map([['i1', { id: 'i1', threadId: 't1', runId: run?.id }]]),
    runs: new Map(run === undefined ? [] : [[run.id, run]]),
  };
}

const running: RunRecord = {
  id: 'r1',
  threadId: 't1',
  inputId: 'i1',
  status: 'running',
  liveOutput: 'r1',
  lastStep: 0,
  lastReplyStep: 0,
  continuedAtStep: null,
};

function events(state: DecisionState, command: Command): ReadonlyArray<OdinEvent> {
  return Result.getOrThrow(decide(state, command));
}

function rejection(state: DecisionState, command: Command): string {
  const result = decide(state, command);
  if (Result.isSuccess(result)) {
    throw new Error(`Expected a rejection, got ${JSON.stringify(result.success)}`);
  }
  return result.failure.rule;
}

/** Receive Input of a chat message as Input `inputId` on `threadId`. */
function receive(inputId: string, threadId = 't1'): Command {
  return {
    _tag: 'ReceiveInput',
    threadId,
    inputId,
    principal: owner,
    input: { kind: 'chat', text: 'Hello?' },
  };
}

/** Start Run, by default of Run r1 for Input i1 on Thread t1. */
function start({
  threadId = 't1',
  runId = 'r1',
  inputId = 'i1',
}: { threadId?: string; runId?: string; inputId?: string } = {}): Command {
  return { _tag: 'StartRun', threadId, runId, inputId, inForce };
}

test('only a running Run can make a Compaction', () => {
  const command = {
    _tag: 'CompactThread',
    runId: 'r1',
    through: 8,
    next: 11,
    summary: 'Brief.',
    modelCallId: 'c1',
  } as const;
  expect(rejection(stateWith(), command)).toBe('RunNotFound');
  expect(rejection(stateWith({ run: { ...running, status: 'waiting' } }), command)).toBe(
    'RunWaitingForOwner',
  );
  expect(rejection(stateWith({ run: { ...running, status: 'stopped' } }), command)).toBe(
    'RunEnded',
  );
});

describe('Configure Agent', () => {
  test('records a new Agent', () => {
    expect(events(emptyDecisionState, { _tag: 'ConfigureAgent', agent })).toEqual([
      { _tag: 'AgentConfigured', ...agent },
    ]);
  });

  test('records nothing when the stored Agent is the same', () => {
    expect(events(stateWith(), { _tag: 'ConfigureAgent', agent })).toEqual([]);
  });

  test('records a change of instructions or model', () => {
    const changed = { ...agent, model: { ...agent.model, model: 'other-model' } };
    expect(events(stateWith(), { _tag: 'ConfigureAgent', agent: changed })).toEqual([
      { _tag: 'AgentConfigured', ...changed },
    ]);
  });

  test('records neither the avatar nor the color of a configured Agent', () => {
    const configured = { ...agent, avatar: 'ravens.svg', color: '#0B6E4F' };
    expect(events(emptyDecisionState, { _tag: 'ConfigureAgent', agent: configured })).toEqual([
      { _tag: 'AgentConfigured', ...agent },
    ]);
  });
});

describe('Open Thread', () => {
  test('opens a Thread for an existing Agent', () => {
    const state = { ...stateWith(), threads: new Map() };
    expect(events(state, { _tag: 'OpenThread', threadId: 't2', agentName: 'Odin' })).toEqual([
      { _tag: 'ThreadOpened', threadId: 't2', agentName: 'Odin' },
    ]);
  });

  test('records nothing when the Thread is already open for the same Agent', () => {
    expect(events(stateWith(), { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' })).toEqual(
      [],
    );
  });

  test('rejects an unknown Agent', () => {
    expect(
      rejection(emptyDecisionState, { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' }),
    ).toBe('AgentNotFound');
  });

  test('rejects a Thread that is open for a different Agent', () => {
    const state = {
      ...stateWith(),
      agents: new Map([
        ['Odin', agent],
        ['Frigg', { ...agent, name: 'Frigg' }],
      ]),
    };
    expect(rejection(state, { _tag: 'OpenThread', threadId: 't1', agentName: 'Frigg' })).toBe(
      'ThreadOpenForAnotherAgent',
    );
  });
});

describe('Receive Input', () => {
  test('records a chat Input from the owner', () => {
    expect(events(stateWith(), receive('i2'))).toEqual([
      {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i2',
        principal: owner,
        input: { kind: 'chat', text: 'Hello?', attachments: [] },
      },
    ]);
  });

  test('names held content by its stored type and size, under the name the Input gives it', () => {
    const id = 'ab'.repeat(32);
    const state = {
      ...stateWith(),
      heldContent: new Map([[id, { contentType: 'image/png', size: 9 }]]),
    };
    const reuse = {
      ...receive('i2'),
      attachments: [{ kind: 'stored', id, name: 'again.png' }],
    } as const;
    expect(events(state, reuse)).toMatchObject([
      { input: { attachments: [{ id, name: 'again.png', contentType: 'image/png', size: 9 }] } },
    ]);
  });

  test('rejects reusing content the store does not hold', () => {
    const reuse = {
      ...receive('i2'),
      attachments: [{ kind: 'stored', id: 'ab'.repeat(32), name: 'gone.png' }],
    } as const;
    expect(rejection(stateWith(), reuse)).toBe('AttachmentNotHeld');
  });

  test('rejects an unknown Thread', () => {
    expect(rejection(stateWith(), receive('i2', 't9'))).toBe('ThreadNotFound');
  });

  test('rejects a repeated Input id', () => {
    expect(rejection(stateWith(), receive('i1'))).toBe('InputExists');
  });
});

describe('Start Run', () => {
  test('starts a Run for an Input and records what was in force', () => {
    expect(events(stateWith(), start())).toEqual([
      { _tag: 'RunStarted', threadId: 't1', runId: 'r1', inputId: 'i1', inForce },
    ]);
  });

  test('rejects an unknown Thread', () => {
    expect(rejection(stateWith(), start({ threadId: 't9' }))).toBe('ThreadNotFound');
  });

  test('rejects an unknown Input', () => {
    expect(rejection(stateWith(), start({ inputId: 'i9' }))).toBe('InputNotFound');
  });

  test("rejects another Thread's Input", () => {
    const state = {
      ...stateWith(),
      threads: new Map([
        ['t1', { id: 't1', agentName: 'Odin' }],
        ['t2', { id: 't2', agentName: 'Odin' }],
      ]),
    };
    expect(rejection(state, start({ threadId: 't2' }))).toBe('InputInAnotherThread');
  });

  test('rejects an Input that already started a Run', () => {
    expect(rejection(stateWith({ run: running }), start({ runId: 'r2' }))).toBe(
      'InputAlreadyStartedRun',
    );
  });

  test('rejects a repeated Run id', () => {
    const state = stateWith({ run: running });
    const withNewInput = {
      ...state,
      inputs: new Map([...state.inputs, ['i2', { id: 'i2', threadId: 't1', runId: undefined }]]),
    };
    expect(rejection(withNewInput, start({ inputId: 'i2' }))).toBe('RunExists');
  });

  test('rejects a second Run while the Thread has a Run that is running', () => {
    const state = stateWith({ run: running });
    const withNewInput = {
      ...state,
      inputs: new Map([...state.inputs, ['i2', { id: 'i2', threadId: 't1', runId: undefined }]]),
    };
    expect(rejection(withNewInput, start({ runId: 'r2', inputId: 'i2' }))).toBe('ThreadBusy');
  });

  test('starts a Run once the Thread has no Run that is running', () => {
    const state = stateWith({ run: { ...running, status: 'completed' } });
    const withNewInput = {
      ...state,
      inputs: new Map([...state.inputs, ['i2', { id: 'i2', threadId: 't1', runId: undefined }]]),
    };
    expect(events(withNewInput, start({ runId: 'r2', inputId: 'i2' }))).toEqual([
      { _tag: 'RunStarted', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
    ]);
  });
});

const settledState = (state: DecisionState = stateWith()): DecisionState => ({
  ...state,
  filing: { ...state.filing, settledAt: '2026-01-01T00:00:00.000Z' },
});
const settle: Command = { _tag: 'SettleThread', agentId: 'Odin', threadId: 't1' };
const returnThread: Command = { _tag: 'ReturnThread', agentId: 'Odin', threadId: 't1' };

describe('Settle Thread', () => {
  test('settles a Thread in the list', () => {
    expect(events(stateWith(), settle)).toEqual([{ _tag: 'ThreadSettled', threadId: 't1' }]);
  });

  test('settles a Thread whose last Run has ended', () => {
    const state = stateWith({ run: { ...running, status: 'failed' } });
    expect(events(state, settle)).toEqual([{ _tag: 'ThreadSettled', threadId: 't1' }]);
  });

  test('records nothing for a settled Thread', () => {
    expect(events(settledState(), settle)).toEqual([]);
  });

  test('rejects a Thread that is foreign or missing', () => {
    expect(rejection(stateWith(), { ...settle, agentId: 'Other' })).toBe('ThreadNotFound');
    expect(rejection(stateWith(), { ...settle, threadId: 't9' })).toBe('ThreadNotFound');
  });

  test('rejects a Thread with a Run that is running', () => {
    const result = decide(stateWith({ run: running }), settle);
    if (Result.isSuccess(result)) {
      throw new Error('Expected a rejection');
    }
    expect(result.failure.rule).toBe('ThreadRunning');
    expect(result.failure.message).toBe(
      'This Thread has a reply in progress. Settle it when the reply finishes.',
    );
  });
});

describe('Return Thread', () => {
  test('returns a settled Thread', () => {
    expect(events(settledState(), returnThread)).toEqual([
      { _tag: 'ThreadReturned', threadId: 't1' },
    ]);
  });

  test('records nothing for a Thread in the list', () => {
    expect(events(stateWith(), returnThread)).toEqual([]);
  });

  test('rejects a Thread that is foreign or missing', () => {
    expect(rejection(settledState(), { ...returnThread, agentId: 'Other' })).toBe('ThreadNotFound');
  });
});

describe('a settled Thread', () => {
  test('is returned by a new Input', () => {
    expect(events(settledState(), receive('i2')).map((event) => event._tag)).toEqual([
      'InputReceived',
      'ThreadReturned',
    ]);
  });

  test('refuses to start a Run', () => {
    const result = decide(settledState(), start());
    if (Result.isSuccess(result)) {
      throw new Error('Expected a rejection');
    }
    expect(result.failure.rule).toBe('ThreadSettled');
    expect(result.failure.message).toBe('This Thread is settled. Return it before starting a Run.');
  });
});

describe('a running Run', () => {
  const record: Command = {
    _tag: 'RecordAssistantMessage',
    runId: 'r1',
    step: 1,
    modelCallId: 'c1',
    messageId: 'm1',
    text: 'Hello from Odin.',
  };

  test("records an assistant message as a step on the Run's own Thread", () => {
    expect(events(stateWith({ run: running }), record)).toEqual([
      {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: 'Hello from Odin.',
        toolCalls: [],
      },
    ]);
  });

  test('completes', () => {
    expect(events(stateWith({ run: running }), { _tag: 'CompleteRun', runId: 'r1' })).toEqual([
      { _tag: 'RunCompleted', threadId: 't1', runId: 'r1' },
    ]);
  });

  test('fails with a reason', () => {
    expect(
      events(stateWith({ run: running }), { _tag: 'FailRun', runId: 'r1', reason: 'boom' }),
    ).toEqual([{ _tag: 'RunFailed', threadId: 't1', runId: 'r1', reason: 'boom' }]);
  });

  test('stops, naming the Principal who stopped it', () => {
    expect(
      events(stateWith({ run: running }), { _tag: 'StopRun', runId: 'r1', principal: owner }),
    ).toEqual([{ _tag: 'RunStopped', threadId: 't1', runId: 'r1', principal: owner }]);
  });

  test.each<Command>([
    record,
    { _tag: 'CompleteRun', runId: 'r1' },
    { _tag: 'StopRun', runId: 'r1', principal: owner },
    { _tag: 'FailRun', runId: 'r1', reason: 'boom' },
  ])('rejects $_tag for an unknown Run', (command) => {
    expect(rejection(stateWith(), command)).toBe('RunNotFound');
  });

  test.each<Command>([
    record,
    { _tag: 'CompleteRun', runId: 'r1' },
    { _tag: 'StopRun', runId: 'r1', principal: owner },
    { _tag: 'FailRun', runId: 'r1', reason: 'boom' },
  ])('rejects $_tag once the Run has ended', (command) => {
    for (const status of ['completed', 'stopped', 'failed'] as const) {
      expect(rejection(stateWith({ run: { ...running, status } }), command)).toBe('RunEnded');
    }
  });
});

describe('Recover Run', () => {
  const recover: Command = { _tag: 'RecoverRun', runId: 'r1', liveOutputId: 'o2', inForce };

  test('continues a Run with no recorded step under its own id, with a new live output', () => {
    expect(events(stateWith({ run: running }), recover)).toEqual([
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 0,
        liveOutputId: 'o2',
        inForce,
        cause: 'restart',
      },
    ]);
  });

  test('completes a Run whose reply was recorded, without another model call', () => {
    expect(
      events(stateWith({ run: { ...running, lastStep: 1, lastReplyStep: 1 } }), recover),
    ).toEqual([{ _tag: 'RunCompleted', threadId: 't1', runId: 'r1' }]);
  });

  test('fails a Run cut off twice at the same step', () => {
    const twice: RunRecord = { ...running, liveOutput: 'o2', continuedAtStep: 0 };

    expect(events(stateWith({ run: twice }), recover)).toEqual([
      { _tag: 'RunFailed', threadId: 't1', runId: 'r1', reason: cutOffTwiceReason },
    ]);
  });

  test('fails a retry that an earlier server left running, which counts as continued once', () => {
    const retry: RunRecord = { ...running, id: 'r2', liveOutput: 'r2' };
    const state: DecisionState = {
      ...stateWith({ run: retry }),
      runs: new Map([
        ['r1', { ...running, status: 'failed' }],
        ['r2', retry],
      ]),
    };

    expect(events(state, { ...recover, runId: 'r2' })).toEqual([
      { _tag: 'RunFailed', threadId: 't1', runId: 'r2', reason: cutOffTwiceReason },
    ]);
  });

  test('rejects an unknown Run', () => {
    expect(rejection(stateWith(), recover)).toBe('RunNotFound');
  });

  test('rejects a Run that has ended', () => {
    for (const status of ['completed', 'failed'] as const) {
      expect(rejection(stateWith({ run: { ...running, status } }), recover)).toBe('RunEnded');
    }
  });
});

/** Tool call `id` of Run r1, from the reply at step 1, not yet started. */
function requested(id: string, name = 'lookup'): ToolCallRecord {
  return {
    id,
    runId: 'r1',
    name,
    arguments: '{"word":"odin"}',
    replyStep: 1,
    toolClass: null,
    decision: null,
    started: false,
    ended: false,
    approval: null,
    verdict: null,
    ownerChoice: null,
    advanceApproval: null,
  };
}

/** Tool call `id`, decided `outcome` by the Policy and not yet started. */
function decided(id: string, outcome: PolicyOutcome): ToolCallRecord {
  return { ...requested(id), decision: outcome };
}

/** Run r1 at `lastStep`, whose reply at step 1 made `toolCalls`. */
function withToolCalls(
  toolCalls: ReadonlyArray<ToolCallRecord>,
  run: Partial<RunRecord> = {},
): DecisionState {
  return {
    ...stateWith({ run: { ...running, lastStep: 1, lastReplyStep: 1, ...run } }),
    toolCalls,
  };
}

describe('Tool calls', () => {
  test("records a reply with its tool calls on the Run's own Thread", () => {
    const toolCalls = [{ id: 'call-1', name: 'lookup', arguments: '{"word":"odin"}' }];

    expect(
      events(stateWith({ run: running }), {
        _tag: 'RecordAssistantMessage',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: '',
        toolCalls,
      }),
    ).toEqual([
      {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: '',
        toolCalls,
      },
    ]);
  });

  test('starts a requested call with its name, Tool class, Principal and arguments', () => {
    expect(
      events(withToolCalls([decided('call-1', 'allow')]), {
        _tag: 'StartToolCall',
        runId: 'r1',
        step: 2,
        toolCallId: 'call-1',
        toolClass: 'read',
        principal: owner,
      }),
    ).toEqual([
      {
        _tag: 'ToolCallStarted',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        toolCallId: 'call-1',
        name: 'lookup',
        toolClass: 'read',
        principal: owner,
        arguments: '{"word":"odin"}',
      },
    ]);
  });

  test('records the result of a call with the time it took', () => {
    expect(
      events(withToolCalls([{ ...requested('call-1'), started: true, toolClass: 'read' }]), {
        _tag: 'EndToolCall',
        runId: 'r1',
        step: 3,
        toolCallId: 'call-1',
        outcome: 'returned',
        content: '{"found":true}',
        durationMs: 12,
      }),
    ).toEqual([
      {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 3,
        toolCallId: 'call-1',
        outcome: 'returned',
        content: '{"found":true}',
        durationMs: 12,
        nothingToReport: false,
      },
    ]);
  });

  test('rejects a call the Run did not request, a second start, and a second result', () => {
    const start = {
      _tag: 'StartToolCall',
      runId: 'r1',
      step: 2,
      toolCallId: 'call-1',
      toolClass: 'read',
      principal: owner,
    } as const;
    const end = {
      _tag: 'EndToolCall',
      runId: 'r1',
      step: 3,
      toolCallId: 'call-1',
      outcome: 'returned',
      content: 'null',
      durationMs: 1,
    } as const;

    expect(rejection(withToolCalls([]), start)).toBe('ToolCallNotFound');
    expect(
      rejection(withToolCalls([{ ...decided('call-1', 'allow'), started: true }]), start),
    ).toBe('ToolCallNotOpen');
    expect(rejection(withToolCalls([{ ...requested('call-1'), ended: true }]), end)).toBe(
      'ToolCallNotOpen',
    );
  });

  test('a stop records every call without a result first: one that started as cut off, one that did not as not run', () => {
    const state = withToolCalls(
      [{ ...requested('call-1'), started: true, toolClass: 'consequential' }, requested('call-2')],
      { lastStep: 2 },
    );

    expect(events(state, { _tag: 'StopRun', runId: 'r1', principal: owner })).toEqual([
      {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 3,
        toolCallId: 'call-1',
        outcome: 'cut-off',
        content: toolCallCutOff.stop,
        durationMs: null,
        nothingToReport: false,
      },
      {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 4,
        toolCallId: 'call-2',
        outcome: 'not-run',
        content: toolCallNotRun,
        durationMs: null,
        nothingToReport: false,
      },
      { _tag: 'RunStopped', threadId: 't1', runId: 'r1', principal: owner },
    ]);
  });

  test('a failure records every call without a result first', () => {
    const state = withToolCalls([{ ...requested('call-1'), started: true, toolClass: 'read' }], {
      lastStep: 2,
    });

    expect(events(state, { _tag: 'FailRun', runId: 'r1', reason: 'boom' })).toEqual([
      expect.objectContaining({ outcome: 'cut-off', content: toolCallCutOff.failure, step: 3 }),
      { _tag: 'RunFailed', threadId: 't1', runId: 'r1', reason: 'boom' },
    ]);
  });

  test.each<[string, ToolCallRecord]>([
    ['never started', requested('call-1')],
    ['waiting for an owner decision', asked('call-1')],
    ['started but not ended', { ...decided('call-1', 'allow'), started: true }],
  ])('a completion is refused while a tool call is %s', (_case, call) => {
    const state = withToolCalls([call], { lastStep: 1 });
    const command: Command = { _tag: 'CompleteRun', runId: 'r1' };

    expect(rejection(state, command)).toBe('ToolCallOpen');
  });

  test('a completion names the first open tool call and what to do', () => {
    const state = withToolCalls([{ ...requested('call-1'), ended: true }, requested('call-2')]);
    const result = decide(state, { _tag: 'CompleteRun', runId: 'r1' });

    if (Result.isSuccess(result)) {
      throw new Error('Expected a rejection');
    }
    expect(result.failure.message).toBe(
      'Run r1 has tool call call-2 without a result. End every tool call before completing the Run.',
    );
  });

  test('a completion succeeds once every tool call has a result', () => {
    const state = withToolCalls([{ ...requested('call-1'), started: true, ended: true }], {
      lastStep: 3,
    });

    expect(events(state, { _tag: 'CompleteRun', runId: 'r1' })).toEqual([
      { _tag: 'RunCompleted', threadId: 't1', runId: 'r1' },
    ]);
  });
});

describe('Recover Run with tool calls', () => {
  const recover: Command = { _tag: 'RecoverRun', runId: 'r1', liveOutputId: 'o2', inForce };

  test('continues a Run whose last reply made tool calls, rather than completing it', () => {
    expect(events(withToolCalls([requested('call-1')]), recover)).toEqual([
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        liveOutputId: 'o2',
        inForce,
        cause: 'restart',
      },
    ]);
  });

  test('continues rather than completes a Run whose last reply called no tool while an earlier call has no result', () => {
    const state = withToolCalls([requested('call-1')], { lastStep: 2, lastReplyStep: 2 });

    expect(events(state, recover)).toEqual([
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        liveOutputId: 'o2',
        inForce,
        cause: 'restart',
      },
    ]);
  });

  test('continues a Run whose tool calls all have results, for its next model call', () => {
    const state = withToolCalls(
      [{ ...requested('call-1'), started: true, ended: true, toolClass: 'read' }],
      { lastStep: 3 },
    );

    expect(events(state, recover)).toEqual([
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 3,
        liveOutputId: 'o2',
        inForce,
        cause: 'restart',
      },
    ]);
  });

  test('records a call that is not a read and was cut off as cut off, and leaves a read to run again', () => {
    const state = withToolCalls(
      [
        { ...requested('call-1'), started: true, ended: true, toolClass: 'read' },
        { ...requested('call-2', 'write'), started: true, toolClass: 'consequential' },
        { ...requested('call-3'), started: true, toolClass: 'read' },
      ],
      { lastStep: 5 },
    );

    expect(events(state, recover)).toEqual([
      {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 6,
        toolCallId: 'call-2',
        outcome: 'cut-off',
        content: toolCallCutOff.restart,
        durationMs: null,
        nothingToReport: false,
      },
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 6,
        liveOutputId: 'o2',
        inForce,
        cause: 'restart',
      },
    ]);
  });

  test('a Run cut off twice at the same step records its open calls before it fails', () => {
    const state = withToolCalls([{ ...requested('call-1'), started: true, toolClass: 'read' }], {
      lastStep: 2,
      continuedAtStep: 2,
    });

    expect(events(state, recover)).toEqual([
      expect.objectContaining({ toolCallId: 'call-1', outcome: 'cut-off', step: 3 }),
      { _tag: 'RunFailed', threadId: 't1', runId: 'r1', reason: cutOffTwiceReason },
    ]);
  });
});

describe('The Policy table', () => {
  const record: Command = {
    _tag: 'RecordPolicyTable',
    tableId: defaultPolicy.id,
    table: defaultPolicy.table,
    source: 'file',
  };

  test('records a table that differs from the last one recorded', () => {
    expect(events({ ...emptyDecisionState, policyTable: null }, record)).toEqual([
      {
        _tag: 'PolicyTableRecorded',
        tableId: defaultPolicy.id,
        table: defaultPolicy.table,
        source: 'file',
      },
    ]);
    expect(events({ ...emptyDecisionState, policyTable: 'an-older-table' }, record)).toHaveLength(
      1,
    );
  });

  test('records nothing when the table is the last one recorded', () => {
    expect(events({ ...emptyDecisionState, policyTable: defaultPolicy.id }, record)).toEqual([]);
  });
});

/** Run r1 with `toolCalls`, under the default table as the last one recorded. */
function withTable(toolCalls: ReadonlyArray<ToolCallRecord>): DecisionState {
  return { ...withToolCalls(toolCalls), policyTable: defaultPolicy.id };
}

describe('The Policy decides each tool call', () => {
  const decideCall = (outcome: PolicyOutcome, tableId = defaultPolicy.id): Command => ({
    _tag: 'DecideToolCall',
    runId: 'r1',
    toolCallId: 'call-1',
    toolClass: 'consequential',
    principal: owner,
    outcome,
    rule: { source: 'default', row: 'owner-consequential' },
    tableId,
    raisedForUnreadableRule: false,
  });
  const startCall: Command = {
    _tag: 'StartToolCall',
    runId: 'r1',
    step: 2,
    toolCallId: 'call-1',
    toolClass: 'consequential',
    principal: owner,
  };
  const refuse: Command = {
    _tag: 'EndToolCall',
    runId: 'r1',
    step: 2,
    toolCallId: 'call-1',
    outcome: 'refused',
    content: 'The Policy denies this tool call.',
    durationMs: null,
  };

  test('records the outcome, the rule that gave it and the table it came from', () => {
    expect(events(withTable([requested('call-1')]), decideCall('review'))).toEqual([
      {
        _tag: 'ToolCallDecided',
        threadId: 't1',
        runId: 'r1',
        toolCallId: 'call-1',
        toolClass: 'consequential',
        principal: owner,
        outcome: 'review',
        rule: { source: 'default', row: 'owner-consequential' },
        tableId: defaultPolicy.id,
        raisedForUnreadableRule: false,
        ownerChoice: null,
        advanceApproval: null,
      },
    ]);
  });

  test('rejects a decision from a table other than the last one recorded', () => {
    expect(rejection(withTable([requested('call-1')]), decideCall('allow', 'another-table'))).toBe(
      'PolicyTableNotRecorded',
    );
  });

  test('decides a call once, and never one that started or ended', () => {
    expect(rejection(withTable([decided('call-1', 'deny')]), decideCall('allow'))).toBe(
      'ToolCallNotOpen',
    );
    expect(
      rejection(withTable([{ ...requested('call-1'), started: true }]), decideCall('allow')),
    ).toBe('ToolCallNotOpen');
    expect(
      rejection(withTable([{ ...requested('call-1'), ended: true }]), decideCall('allow')),
    ).toBe('ToolCallNotOpen');
    expect(rejection(withTable([]), decideCall('allow'))).toBe('ToolCallNotFound');
  });

  test('starts only a call the Policy allowed', () => {
    for (const outcome of ['deny', 'ask', 'review'] as const) {
      expect(rejection(withTable([decided('call-1', outcome)]), startCall)).toBe(
        'ToolCallNotAllowed',
      );
    }
    expect(rejection(withTable([requested('call-1')]), startCall)).toBe('ToolCallNotAllowed');
  });

  test('refuses only a call the Policy did not allow', () => {
    for (const outcome of ['deny', 'ask', 'review'] as const) {
      expect(events(withTable([decided('call-1', outcome)]), refuse)).toEqual([
        expect.objectContaining({ _tag: 'ToolCallEnded', outcome: 'refused', durationMs: null }),
      ]);
    }
    expect(rejection(withTable([decided('call-1', 'allow')]), refuse)).toBe('ToolCallNotRefusable');
    expect(rejection(withTable([requested('call-1')]), refuse)).toBe('ToolCallNotRefusable');
  });
});

/** Tool call `id`, decided ask, with its Approval in `state`. */
const asked = (id: string, state: ApprovalState = { kind: 'waiting' }): ToolCallRecord => ({
  ...decided(id, 'ask'),
  toolClass: 'consequential',
  approval: {
    id: `a-${id}`,
    runId: 'r1',
    toolCallId: id,
    requestedAt: '2026-12-14T10:00:00.000Z',
    state,
  },
});

/** The owner's approval of `approvalId`, 4.5 seconds after the ask. */
const answerOf = (approvalId: string): Command => ({
  _tag: 'AnswerApproval',
  approvalId,
  answer: 'approved',
  principal: owner,
  answeredAt: '2026-12-14T10:00:04.500Z',
  liveOutputId: 'o2',
  inForce,
});

describe('Approvals', () => {
  const request: Command = {
    _tag: 'RequestApproval',
    runId: 'r1',
    toolCallId: 'call-1',
    approvalId: 'a-call-1',
    text: { request: 'Send it?', approve: 'Send', deny: 'Don’t' },
    why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  };

  test('asks only about a call the Policy decided ask, and only once', () => {
    expect(rejection(withToolCalls([decided('call-1', 'allow')]), request)).toBe(
      'ToolCallNotAsked',
    );
    expect(rejection(withToolCalls([asked('call-1')]), request)).toBe('ToolCallNotAsked');
    expect(events(withToolCalls([decided('call-1', 'ask')]), request)).toMatchObject([
      { _tag: 'ApprovalRequested', approvalId: 'a-call-1', toolName: 'lookup' },
    ]);
  });

  test('asks for the owner’s choice only about a call its tool’s check raised to ask', () => {
    const ownerChoice: Command = { ...request, why: { source: 'owner-choice', choice: 'title' } };
    const read = { choice: 'title', value: 'Mine', byOwner: true } as const;
    const policyAsked = { ...decided('call-1', 'ask'), ownerChoice: { ...read, raised: false } };
    const raised = { ...decided('call-1', 'ask'), ownerChoice: { ...read, raised: true } };

    expect(rejection(withToolCalls([policyAsked]), ownerChoice)).toBe('ToolCallNotAsked');
    expect(events(withToolCalls([raised]), ownerChoice)).toMatchObject([
      { _tag: 'ApprovalRequested', why: { source: 'owner-choice', choice: 'title' } },
    ]);
  });

  test('a Run waits only once every call but those that ask has a result', () => {
    const wait: Command = { _tag: 'WaitForOwner', runId: 'r1' };
    expect(rejection(withToolCalls([asked('call-1'), requested('call-2')]), wait)).toBe(
      'NothingToWaitFor',
    );
    expect(rejection(withToolCalls([{ ...requested('call-1'), ended: true }]), wait)).toBe(
      'NothingToWaitFor',
    );
    expect(events(withToolCalls([asked('call-1')]), wait)).toEqual([
      { _tag: 'RunWaiting', threadId: 't1', runId: 'r1' },
    ]);
  });

  test('an answer is the next step, with how long it waited, and the last answer continues the Run', () => {
    const waiting = { status: 'waiting' as const, lastStep: 3 };
    const two = withToolCalls([asked('call-1'), asked('call-2')], waiting);
    expect(events(two, answerOf('a-call-1'))).toEqual([
      expect.objectContaining({ _tag: 'ApprovalAnswered', step: 4, waitedMs: 4500 }),
    ]);
    const last = withToolCalls(
      [
        asked('call-1', {
          kind: 'answered',
          answer: 'declined',
          answeredAt: '2026-12-14T10:00:01.000Z',
          waitedMs: 1000,
        }),
        asked('call-2'),
      ],
      waiting,
    );
    expect(events(last, answerOf('a-call-2'))).toEqual([
      expect.objectContaining({ _tag: 'ApprovalAnswered', step: 4 }),
      {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 4,
        liveOutputId: 'o2',
        inForce,
        cause: 'answer',
      },
    ]);
    expect(rejection(last, answerOf('a-call-1'))).toBe('ApprovalAnswered');
  });

  test('an answer is refused while the Run still runs, and once it has ended', () => {
    expect(rejection(withToolCalls([asked('call-1')]), answerOf('a-call-1'))).toBe('RunNotWaiting');
    expect(
      rejection(
        withToolCalls([asked('call-1', { kind: 'retired' })], { status: 'stopped' }),
        answerOf('a-call-1'),
      ),
    ).toBe('RunNotWaiting');
    expect(rejection(withToolCalls([asked('call-1')]), answerOf('a-other'))).toBe(
      'ApprovalNotFound',
    );
  });

  test('only an approved call of those that asked can start', () => {
    const start: Command = {
      _tag: 'StartToolCall',
      runId: 'r1',
      step: 5,
      toolCallId: 'call-1',
      toolClass: 'consequential',
      principal: owner,
    };
    expect(rejection(withToolCalls([asked('call-1')]), start)).toBe('ToolCallNotAllowed');
    const approved = asked('call-1', {
      kind: 'answered',
      answer: 'approved',
      answeredAt: '2026-12-14T10:00:01.000Z',
      waitedMs: 1000,
    });
    const state = { ...withToolCalls([approved]), policyTable: defaultPolicy.id };
    expect(rejection(state, start)).toBe('PolicyTableNotRecorded');
    expect(rejection(state, { ...start, tableId: 'stale' })).toBe('PolicyTableNotRecorded');
    expect(events(state, { ...start, tableId: defaultPolicy.id })).toMatchObject([
      { _tag: 'ToolCallStarted', toolCallId: 'call-1' },
    ]);
  });

  test('the Policy decides an approved call again only to deny it, and a call it denied cannot start', () => {
    const decideAgain = (outcome: PolicyOutcome): Command => ({
      _tag: 'DecideToolCall',
      runId: 'r1',
      toolCallId: 'call-1',
      toolClass: 'consequential',
      principal: owner,
      outcome,
      rule: { source: 'file', rule: 1 },
      tableId: defaultPolicy.id,
      raisedForUnreadableRule: false,
    });
    const approvedState: ApprovalState = {
      kind: 'answered',
      answer: 'approved',
      answeredAt: '2026-12-14T10:00:01.000Z',
      waitedMs: 1000,
    };
    const approved = {
      ...withToolCalls([asked('call-1', approvedState)]),
      policyTable: defaultPolicy.id,
    };
    expect(events(approved, decideAgain('deny'))).toMatchObject([
      { _tag: 'ToolCallDecided', toolCallId: 'call-1', outcome: 'deny' },
    ]);
    expect(rejection(approved, decideAgain('allow'))).toBe('ToolCallNotOpen');
    expect(rejection(approved, decideAgain('ask'))).toBe('ToolCallNotOpen');

    // An ask the owner has not approved keeps its one decision.
    const waiting = { ...withToolCalls([asked('call-1')]), policyTable: defaultPolicy.id };
    expect(rejection(waiting, decideAgain('deny'))).toBe('ToolCallNotOpen');

    const denied = {
      ...withToolCalls([{ ...asked('call-1', approvedState), decision: 'deny' as const }]),
      policyTable: defaultPolicy.id,
    };
    expect(rejection(denied, decideAgain('deny'))).toBe('ToolCallNotOpen');
    expect(
      rejection(denied, {
        _tag: 'StartToolCall',
        runId: 'r1',
        step: 5,
        toolCallId: 'call-1',
        toolClass: 'consequential',
        principal: owner,
      }),
    ).toBe('ToolCallNotAllowed');
  });

  test('only Stop ends a waiting Run', () => {
    const waiting = withToolCalls([asked('call-1')], { status: 'waiting' });
    expect(rejection(waiting, { _tag: 'CompleteRun', runId: 'r1' })).toBe('RunWaitingForOwner');
    expect(rejection(waiting, { _tag: 'FailRun', runId: 'r1', reason: 'No.' })).toBe(
      'RunWaitingForOwner',
    );
    expect(events(waiting, { _tag: 'StopRun', runId: 'r1', principal: owner })).toMatchObject([
      { _tag: 'ToolCallEnded', outcome: 'not-run', content: toolCallRetired },
      { _tag: 'RunStopped' },
    ]);
  });
});

/** The Judge's verdict on call-1, with a reason. */
const judged = (verdict: 'run' | 'ask', toolCallId = 'call-1'): Command => ({
  _tag: 'RecordJudgeVerdict',
  runId: 'r1',
  toolCallId,
  verdict,
  reason: verdict === 'run' ? 'The owner asked for this note.' : 'The owner named someone else.',
  failure: null,
  modelCallId: 'judge-call-1',
});
/** Call-1, decided review, with `verdict` once judged. */
const reviewed = (verdict: ToolCallRecord['verdict'] = null): ToolCallRecord => ({
  ...decided('call-1', 'review'),
  toolClass: 'consequential',
  verdict,
});
describe("The Judge's verdict", () => {
  const start: Command = {
    _tag: 'StartToolCall',
    runId: 'r1',
    step: 2,
    toolCallId: 'call-1',
    toolClass: 'consequential',
    principal: owner,
  };
  const askOwner: Command = {
    _tag: 'RequestApproval',
    runId: 'r1',
    toolCallId: 'call-1',
    approvalId: 'a-call-1',
    text: { request: 'Send it?', approve: 'Send', deny: 'Don’t' },
    why: { source: 'judge', reason: 'The owner named someone else.' },
  };

  test("records the verdict on a reviewed call with its reason and the Judge's Model call", () => {
    expect(events(withToolCalls([reviewed()]), judged('ask'))).toEqual([
      {
        _tag: 'JudgeVerdictRecorded',
        threadId: 't1',
        runId: 'r1',
        toolCallId: 'call-1',
        verdict: 'ask',
        reason: 'The owner named someone else.',
        failure: null,
        modelCallId: 'judge-call-1',
      },
    ]);
  });

  test('judges only a call the Policy decided review, and only once', () => {
    for (const outcome of ['allow', 'ask', 'deny'] as const) {
      expect(rejection(withToolCalls([decided('call-1', outcome)]), judged('run'))).toBe(
        'ToolCallNotReviewed',
      );
    }
    expect(rejection(withToolCalls([requested('call-1')]), judged('run'))).toBe(
      'ToolCallNotReviewed',
    );
    expect(rejection(withToolCalls([reviewed('ask')]), judged('run'))).toBe('ToolCallNotReviewed');
    expect(rejection(withToolCalls([{ ...reviewed(), ended: true }]), judged('run'))).toBe(
      'ToolCallNotOpen',
    );
    expect(rejection(withToolCalls([]), judged('run'))).toBe('ToolCallNotFound');
    expect(rejection(withToolCalls([reviewed()], { status: 'waiting' }), judged('run'))).toBe(
      'RunEnded',
    );
  });

  test('a reviewed call starts only after a verdict of run', () => {
    expect(events(withToolCalls([reviewed('run')]), start)).toMatchObject([
      { _tag: 'ToolCallStarted', toolCallId: 'call-1' },
    ]);
    expect(rejection(withToolCalls([reviewed()]), start)).toBe('ToolCallNotAllowed');
    expect(rejection(withToolCalls([reviewed('ask')]), start)).toBe('ToolCallNotAllowed');
  });

  test("a Judge's Approval is asked only after a verdict of ask", () => {
    expect(events(withToolCalls([reviewed('ask')]), askOwner)).toMatchObject([
      {
        _tag: 'ApprovalRequested',
        why: { source: 'judge', reason: 'The owner named someone else.' },
      },
    ]);
    expect(rejection(withToolCalls([reviewed()]), askOwner)).toBe('ToolCallNotAsked');
    expect(rejection(withToolCalls([reviewed('run')]), askOwner)).toBe('ToolCallNotAsked');
  });
});

test('a Compaction covers a delivered report between whole Runs', () => {
  const ended = { status: 'completed', open: 0 } as const;
  const context = [
    { sequence: 1, role: 'user', runId: 'r0', ...ended },
    { sequence: 2, role: 'assistant', runId: 'r0', ...ended },
    { sequence: 3, role: 'report', runId: null, status: null, open: 0 },
    { sequence: 4, role: 'user', runId: 'r1', status: 'running', open: 0 },
  ] as const;
  const compaction = {
    _tag: 'CompactThread',
    runId: 'r1',
    through: 3,
    next: 4,
    summary: 'The disk check reported /var at 91%.',
    modelCallId: 'c1',
  } as const;
  expect(events({ ...stateWith({ run: running }), context }, compaction)).toEqual([
    { ...compaction, _tag: 'ThreadCompacted', threadId: 't1' },
  ]);
});

const taken = 'That name is in use. Choose another Topic name.';
const shape = 'Choose a single-line name of 1 to 80 characters.';
const controlInName = 'Choose a name without control characters.';
const controlInTitle = 'Choose a title without control characters.';

const topic = (id: string, name: string) => ({ id, name, revision: `${id}-1` });
const holding = (...topics: ReadonlyArray<ReturnType<typeof topic>>): DecisionState => ({
  ...stateWith(),
  topics,
});
const create = (name: string): Command => ({
  _tag: 'CreateTopic',
  agentId: agent.name,
  topicId: 'new',
  name,
});
const rename = (name: string, topicId = 'other'): Command => ({
  _tag: 'RenameTopic',
  agentId: agent.name,
  topicId,
  name,
  revision: `${topicId}-1`,
});
const retitle = (title: string): Command => ({
  _tag: 'RenameThread',
  agentId: agent.name,
  threadId: 't1',
  principal: owner,
  title,
  source: 'owner',
});
const sentence = (state: DecisionState, command: Command) => {
  const result = decide(state, command);
  return Result.isFailure(result) ? result.failure.message : 'accepted';
};

describe('Topic names and Thread titles that only look different', () => {
  const state = holding(topic('fleet', 'Fleet'), topic('other', 'Other'));

  test('an addition that shows nothing, or a change of width, does not make a name new', () => {
    for (const name of [
      'Fle\u200bet',
      'Fleet\u2800',
      'ＦＬＥＥＴ',
      'Un\u200dfiled',
      'Ｕｎｆｉｌｅｄ',
      'All\u00a0Threads\u200b',
      'Ａｌｌ　Ｔｈｒｅａｄｓ',
    ]) {
      expect([name, sentence(state, create(name))]).toEqual([name, taken]);
      expect([name, sentence(state, rename(name))]).toEqual([name, taken]);
    }
  });

  test('a second space, or an invisible character by a capital sigma, does not make a name new', () => {
    const held = holding(
      topic('ops', 'Fleet Ops'),
      topic('odos', 'ΟΔΟΣΑ'),
      topic('other', 'Other'),
    );
    for (const name of [
      'All  Threads',
      'All \u200b Threads',
      'All \u00a0Threads',
      'Fleet  Ops',
      'ΟΔΟΣ\u2800Α',
      'ΟΔΟΣ\u3164Α',
      'ΟΔΟΣ\u115fΑ',
      'οδος\u2800α',
    ]) {
      expect([name, sentence(held, create(name))]).toEqual([name, taken]);
      expect([name, sentence(held, rename(name))]).toEqual([name, taken]);
    }
  });

  test('a name that visibly differs from a taken one is accepted', () => {
    for (const [held, name] of [
      ['Area m2', 'Area m²'],
      ['Plan 1', 'Plan ①'],
      ['OdinTM', 'Odin™'],
      ['👨👩👧', '👨\u200d👩\u200d👧'],
      [
        '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} Football',
        '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f} Football',
      ],
    ] as const) {
      const both = holding(topic('held', held), topic('other', 'Other'));
      expect([name, sentence(both, create(name))]).toEqual([name, 'accepted']);
      expect([name, sentence(both, rename(name))]).toEqual([name, 'accepted']);
    }
  });

  test('a name with nothing to see in it is not a name', () => {
    for (const name of ['\u200b', '\u3164\ufe0f', '\u2800']) {
      expect(sentence(state, create(name))).toBe(shape);
      expect(sentence(state, rename(name))).toBe(shape);
    }
  });

  test('a control character inside a name or a title is refused', () => {
    for (const bad of ['a\u0000b', 'a\tb', 'a\u001bb', 'a\u007fb', 'a\u009bb']) {
      expect(sentence(state, create(bad))).toBe(controlInName);
      expect(sentence(state, rename(bad))).toBe(controlInName);
      expect(sentence(state, retitle(bad))).toBe(controlInTitle);
    }
  });

  test('a multilingual name, a joined emoji and direction marks are kept as written', () => {
    for (const name of [
      'Ｏｐｓ',
      'می\u200cخواهم',
      'क्\u200dष',
      '👨\u200d👩\u200d👧 Family',
      '\u2067שלום\u2069',
      'Cafe\u0301 ❤\ufe0f',
    ]) {
      expect(events(state, create(name))).toMatchObject([{ _tag: 'TopicCreated', name }]);
      expect(events(state, rename(name))).toMatchObject([{ _tag: 'TopicRenamed', name }]);
      expect(events(state, retitle(name))).toMatchObject([{ _tag: 'ThreadRenamed', title: name }]);
    }
  });

  test('a Topic keeps the name it has, and never conflicts with itself', () => {
    const old = holding(
      topic('fleet', 'Fleet'),
      topic('other', 'Fle\u200bet'),
      topic('tab', 'a\tb'),
      topic('reserved', 'Unfiled\u200b'),
    );
    expect(events(old, rename('Fle\u200bet'))).toEqual([]);
    expect(events(old, rename('a\tb', 'tab'))).toEqual([]);
    expect(events(old, rename('Unfiled\u200b', 'reserved'))).toEqual([]);
    // A changed name is checked, against the old lookalike too.
    expect(sentence(old, rename('FLE\u200bET'))).toBe(taken);
    expect(events(state, rename('FLEET', 'fleet'))).toMatchObject([{ name: 'FLEET' }]);
  });

  test('a Thread keeps the title it shows', () => {
    const shown = { ...stateWith(), threadTitle: 'a\tb' };
    expect(events(shown, retitle('a\tb'))).toEqual([]);
    expect(sentence(shown, retitle('a\tc'))).toBe(controlInTitle);
  });
});
