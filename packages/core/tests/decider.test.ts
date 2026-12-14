import { Result } from 'effect';
import { describe, expect, test } from 'vite-plus/test';
import { cutOffTwiceReason, decide, emptyDecisionState } from '../src/thread-store/decider.ts';
import type {
  AgentRecord,
  Command,
  DecisionState,
  RunRecord,
} from '../src/thread-store/decider.ts';
import type { OdinEvent } from '../src/thread-store/events.ts';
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
      { _tag: 'RunContinued', threadId: 't1', runId: 'r1', step: 0, liveOutputId: 'o2', inForce },
    ]);
  });

  test('completes a Run whose reply was recorded, without another model call', () => {
    expect(events(stateWith({ run: { ...running, lastStep: 1 } }), recover)).toEqual([
      { _tag: 'RunCompleted', threadId: 't1', runId: 'r1' },
    ]);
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
