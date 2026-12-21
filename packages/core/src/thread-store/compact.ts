import { randomUUID } from 'node:crypto';
import { convertSchemaToJsonSchema } from '@tanstack/ai';
import type { FetchWrapper, ModelMessage } from '@tanstack/ai';
import { Clock, Effect, Ref } from 'effect';
import type { Compaction } from '../compaction.ts';
import { nothingHeard } from '../model-answer.ts';
import type { ToolRegistry } from '../tools.ts';
import { briefMessage, replyContext } from './model-messages.ts';
import { ThreadStore } from './store.ts';

// A provider-independent estimate. Images consume visual tokens rather than
// the tokens of their base64 encoding. Allow for framing on every message.
const textTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 4);

function messageTokens(message: ModelMessage): number {
  const { content, ...metadata } = message;
  const body =
    typeof content === 'string'
      ? textTokens(content)
      : (content ?? []).reduce(
          (size, part) => size + (part.type === 'image' ? 1600 : textTokens(JSON.stringify(part))),
          0,
        );
  return textTokens(JSON.stringify(metadata)) + body + 4;
}

/** Indexes come from stored Inputs. A reopened image can add a user-role
 * message to a request without starting another Run. */
export function planCompaction(
  messages: ReadonlyArray<ModelMessage>,
  starts: ReadonlyArray<number>,
  fixed: number,
  window: number,
) {
  const sizes = messages.map(messageTokens);
  const total = fixed + sizes.reduce((sum, size) => sum + size, 0);
  if (total < window * 0.75 || starts.length < 2) {
    return { total, keepFrom: 0 };
  }
  // Reserve space for the new brief before filling the remainder from the end.
  let remaining = window * 0.375 - fixed - Math.min(2048, window * 0.04);
  let keepFrom = messages.length;
  for (let i = starts.length - 1; i > 0; i--) {
    const start = starts[i];
    for (let j = start; j < keepFrom; j++) {
      remaining -= sizes[j];
    }
    if (remaining < 0 && i !== starts.length - 1) {
      break;
    }
    keepFrom = start;
  }
  return { total, keepFrom };
}

export function fixedTokens(instructions: string, tools: ToolRegistry) {
  const offered = tools.tools.map(({ name, description, inputSchema }) => ({
    type: 'function',
    function: { name, description, parameters: convertSchemaToJsonSchema(inputSchema) },
  }));
  return textTokens(instructions) + (offered.length ? textTokens(JSON.stringify(offered)) : 0);
}

interface Check {
  readonly runId: string;
  readonly threadId: string;
  readonly step: number;
  readonly fixed: number;
  readonly model: Compaction;
  readonly record: (id: string) => FetchWrapper;
  readonly stopping: Effect.Effect<boolean>;
}

const contextTooLarge =
  'This Thread still exceeds the model’s context window. Start a new Thread with less material or choose a model with a larger window.';

/** Called after all tool results are in, before starting the reply it prepares. */
export function prepareReply(check: Check) {
  return Effect.gen(function* () {
    const { threadId, runId, model, fixed } = check;
    const store = yield* ThreadStore;
    const { history, summary, messages } = yield* replyContext(threadId);
    const offset = summary === null ? 0 : 1;
    const starts = history.flatMap((row, i) => (row.role === 'user' ? [i + offset] : []));
    const { total, keepFrom } = planCompaction(messages, starts, fixed, model.window);
    const unchanged = (error?: string | null) => {
      if (total < model.window) {
        return messages;
      }
      return error
        ? `Compaction failed. ${error} The unchanged Thread exceeds the model’s context window. Resolve the Compaction error and try again.`
        : contextTooLarge;
    };
    if (!keepFrom) {
      return unchanged();
    }
    // A failed attempt stays failed through Approval and restart continuations.
    const priorFailure = (yield* store.modelCalls(runId)).find(
      (c) => c.purpose === 'compaction' && c.outcome === 'failed',
    );
    if (priorFailure) {
      return unchanged(priorFailure.error);
    }
    const cut = keepFrom - offset;
    const through = history[cut - 1].sequence;
    const next = history[cut].sequence;
    const refs = (yield* store.threadAttachments(threadId)).flatMap((row) =>
      row.sequence < next ? row.attachments : [],
    );
    const input = JSON.stringify({ previousBrief: summary, history: history.slice(0, cut) });
    const id = randomUUID();
    const startedAt = yield* Clock.currentTimeMillis;
    yield* store.startModelCall({
      id,
      runId,
      threadId,
      step: check.step,
      purpose: 'compaction',
      provider: model.provider,
      model: model.model,
      startedAt: new Date(startedAt).toISOString(),
    });
    // An interruption keeps the response as received: the text so far and
    // when the first chunk came. The brief is never published from it.
    const hearing = yield* Ref.make(nothingHeard);
    const heard = yield* model.summarize(input, check.record(id), hearing).pipe(
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          const stopped = yield* check.stopping;
          const received = yield* Ref.get(hearing);
          yield* store
            .endModelCall(
              {
                id,
                endedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
                outcome: stopped ? 'stopped' : 'failed',
                firstChunkMs:
                  received.firstChunkAt === undefined ? null : received.firstChunkAt - startedAt,
                error: stopped ? null : 'Compaction interrupted.',
                finishReason: null,
                usage: null,
                response: [...received.texts].map(([messageId, text]) => ({ messageId, text })),
              },
              [],
            )
            .pipe(Effect.ignore);
        }),
      ),
    );
    const response = [...heard.texts].map(([messageId, text]) => ({ messageId, text }));
    const brief = response
      .map((m) => m.text)
      .join('')
      .trim();
    const replacement = briefMessage(brief, refs);
    const retained = messages.slice(keepFrom);
    const reduced =
      fixed + messageTokens(replacement) + retained.reduce((n, m) => n + messageTokens(m), 0);
    const error =
      heard.error ?? (reduced >= total ? 'The working brief did not reduce the Context.' : null);
    yield* Effect.uninterruptible(
      store.endModelCall(
        {
          id,
          endedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          outcome: error === null ? 'finished' : 'failed',
          firstChunkMs: heard.firstChunkAt === undefined ? null : heard.firstChunkAt - startedAt,
          usage: heard.usage,
          finishReason: heard.finishReason,
          error,
          response,
        },
        error === null
          ? [{ _tag: 'CompactThread', runId, through, next, summary: brief, modelCallId: id }]
          : [],
      ),
    );
    if (error !== null) {
      console.error(`Compaction failed for Run ${runId}: ${error}`);
      return unchanged(error);
    }
    if (reduced >= model.window) {
      return contextTooLarge;
    }
    return [replacement, ...retained];
  });
}
