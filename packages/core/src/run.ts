import type {
  AnyTextAdapter,
  FetchWrapper,
  ModelMessage,
  StreamChunk,
  UIMessage,
} from '@tanstack/ai';
import { chat } from '@tanstack/ai-effect';
import type { AIError } from '@tanstack/ai-effect';
import type { Stream } from 'effect';
import type { AgentConfig } from './agent-config.ts';

/** The messages a Run answers: the Thread so far, ending with the new Input. */
export type RunMessages = Array<UIMessage | ModelMessage>;

/**
 * Starts one Run of the agent loop for an Agent and streams its chunks. The
 * Agent's instructions go to the model as the system prompt. Interrupting the
 * stream aborts the model request. `wrapFetch` sees each model request as it
 * goes out, which is how a Model call's Context is recorded (ADR-0009).
 *
 * The chunks are TanStack AI's own. Odin's stored event types come with the
 * Thread store (ADR-0002).
 */
export function startRun({
  agent,
  adapter,
  messages,
  threadId,
  runId,
  wrapFetch,
}: {
  readonly agent: AgentConfig;
  readonly adapter: AnyTextAdapter;
  readonly messages: RunMessages;
  readonly threadId: string;
  readonly runId: string;
  readonly wrapFetch?: FetchWrapper;
}): Stream.Stream<StreamChunk, AIError> {
  return chat({
    adapter,
    messages,
    systemPrompts: [agent.instructions],
    stream: true,
    threadId,
    runId,
    wrapFetch,
  });
}
