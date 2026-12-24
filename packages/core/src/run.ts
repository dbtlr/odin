import type {
  AnyTextAdapter,
  FetchWrapper,
  ModelMessage,
  StreamChunk,
  UIMessage,
} from '@tanstack/ai';
import { maxIterations } from '@tanstack/ai';
import { chat } from '@tanstack/ai-effect';
import type { AIError } from '@tanstack/ai-effect';
import type { Stream } from 'effect';
import type { AgentConfig } from './agent-config.ts';
import { offeredTools } from './tools.ts';
import type { ToolRegistry } from './tools.ts';

/** The messages a Run answers: the Thread so far, ending with the new Input. */
export type RunMessages = Array<UIMessage | ModelMessage>;

/**
 * Makes one Model call of a Run for an Agent, one chat() limited to one model
 * turn, and streams its chunks. The Agent's instructions go to the model
 * as the system prompt, and the model is
 * offered `tools` without their implementations: the call ends with any tool
 * calls the model makes, and Odin runs them between Model calls.
 * Interrupting the stream aborts the model request. `wrapFetch` sees each
 * model request as it goes out, which is how a Model call's Context is
 * recorded.
 *
 * The chunks are TanStack AI's own. Odin's stored event types come with the
 * Thread store.
 */
export function startRun({
  agent,
  adapter,
  messages,
  threadId,
  runId,
  tools,
  wrapFetch,
}: {
  readonly agent: AgentConfig;
  readonly adapter: AnyTextAdapter;
  readonly messages: RunMessages;
  readonly threadId: string;
  readonly runId: string;
  /** The tools offered. A Run with none offers no tools, and its request carries none. */
  readonly tools?: ToolRegistry;
  readonly wrapFetch?: FetchWrapper;
}): Stream.Stream<StreamChunk, AIError> {
  const offered = tools === undefined ? [] : offeredTools(tools);
  return chat({
    adapter,
    messages,
    systemPrompts: [agent.instructions],
    stream: true,
    threadId,
    runId,
    wrapFetch,
    tools: offered.length === 0 ? undefined : offered,
    // One model turn: chat() never calls the model again on a tool result it
    // produced itself, such as its error for a tool it was not offered.
    agentLoopStrategy: maxIterations(1),
    // TanStack's own logger prints the provider's error text.
    debug: false,
  });
}
