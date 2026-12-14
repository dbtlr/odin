import { expect, test } from 'vite-plus/test';
import { chatViewOf } from '../src/thread-store/chat-view.ts';
import type { OdinEvent, StoredEvent } from '../src/thread-store/events.ts';

const inForce = {
  sections: { identity: 'a', instructions: 'b', model: 'c', phrases: 'd' },
  model: { provider: 'Default', model: 'm' },
  serverVersion: '0',
};

const at = (sequence: number, recordedAt: string, event: OdinEvent): StoredEvent => ({
  sequence,
  eventId: `e${sequence}`,
  streamId: 'thread:t1',
  streamVersion: sequence,
  recordedAt,
  event,
});

test('a Run that continued after a restart is timed from when it continued', () => {
  const view = chatViewOf(
    [
      at(1, '2026-12-12T11:00:00.000Z', {
        _tag: 'ThreadOpened',
        threadId: 't1',
        agentName: 'Odin',
      }),
      at(2, '2026-12-12T11:00:00.000Z', {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i1',
        principal: { kind: 'owner' },
        input: { kind: 'chat', text: 'Hello?', attachments: [] },
      }),
      at(3, '2026-12-12T11:00:00.000Z', {
        _tag: 'RunStarted',
        threadId: 't1',
        runId: 'r1',
        inputId: 'i1',
        inForce,
      }),
      at(4, '2026-12-12T11:30:00.000Z', {
        _tag: 'RunContinued',
        threadId: 't1',
        runId: 'r1',
        step: 0,
        liveOutputId: 'o2',
        inForce,
      }),
      at(5, '2026-12-12T11:30:14.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: 'Hi.',
        toolCalls: [],
      }),
      at(6, '2026-12-12T11:30:14.000Z', { _tag: 'RunCompleted', threadId: 't1', runId: 'r1' }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  // The restart, then the continuation, then the end: never a start that
  // comes before the restart, and never a duration that counts the outage.
  expect(view.transcript[0]).toMatchObject({
    restartedAt: '2026-12-12T11:30:00.000Z',
    startedAt: '2026-12-12T11:30:00.000Z',
    endedAt: '2026-12-12T11:30:14.000Z',
    liveOutput: 'o2',
    status: 'completed',
  });
});

test('a call the Policy refused is listed as not run, and its decision is not a reply or an end', () => {
  const view = chatViewOf(
    [
      at(1, '2026-12-12T11:00:00.000Z', {
        _tag: 'ThreadOpened',
        threadId: 't1',
        agentName: 'Odin',
      }),
      at(2, '2026-12-12T11:00:00.000Z', {
        _tag: 'InputReceived',
        threadId: 't1',
        inputId: 'i1',
        principal: { kind: 'owner' },
        input: { kind: 'chat', text: 'Send it', attachments: [] },
      }),
      at(3, '2026-12-12T11:00:00.000Z', {
        _tag: 'RunStarted',
        threadId: 't1',
        runId: 'r1',
        inputId: 'i1',
        inForce,
      }),
      at(4, '2026-12-12T11:00:01.000Z', {
        _tag: 'AssistantMessageRecorded',
        threadId: 't1',
        runId: 'r1',
        step: 1,
        modelCallId: 'c1',
        messageId: 'm1',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{}' }],
      }),
      at(5, '2026-12-12T11:00:01.000Z', {
        _tag: 'ToolCallDecided',
        threadId: 't1',
        runId: 'r1',
        toolCallId: 'call-1',
        toolClass: 'consequential',
        principal: { kind: 'owner' },
        outcome: 'deny',
        rule: { source: 'file', rule: 1 },
        tableId: 'p1',
        raisedForUnreadableRule: false,
      }),
      at(6, '2026-12-12T11:00:01.000Z', {
        _tag: 'ToolCallEnded',
        threadId: 't1',
        runId: 'r1',
        step: 2,
        toolCallId: 'call-1',
        outcome: 'refused',
        content: 'The Policy denies this tool call.',
        durationMs: null,
      }),
    ],
    't1',
    [],
    new Map(),
    new Map(),
  );

  expect(view.transcript[0]).toMatchObject({
    status: 'thinking',
    toolCalls: [{ id: 'call-1', name: 'send_note', outcome: 'not-run', durationMs: null }],
  });
});
