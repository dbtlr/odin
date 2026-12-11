// The Agent and chat turn the Thread store tests share. No test runner
// imports here, so a child process can load this file too.
import type { AgentRecord, Command } from '../../src/thread-store/decider.ts';

export const agent: AgentRecord = {
  name: 'Odin',
  instructions: 'You are Odin. Answer briefly.',
  model: {
    provider: 'openai-compatible',
    baseURL: 'https://models.example/v1',
    model: 'test-model',
    apiKeyEnv: 'TEST_KEY',
  },
};

export const owner = { kind: 'owner' } as const;

/** The commands of one chat turn on Thread t1 that starts Run r1. */
export const openTurn: ReadonlyArray<Command> = [
  { _tag: 'OpenThread', threadId: 't1', agentName: 'Odin' },
  {
    _tag: 'ReceiveInput',
    threadId: 't1',
    inputId: 'i1',
    principal: owner,
    input: { kind: 'chat', text: 'Hello?' },
  },
  { _tag: 'StartRun', threadId: 't1', runId: 'r1', inputId: 'i1' },
];
