import { randomUUID } from 'node:crypto';
import { convertSchemaToJsonSchema } from '@tanstack/ai';
import type { FetchWrapper, ModelMessage } from '@tanstack/ai';
import { Clock, Effect, Ref } from 'effect';
import { briefRequestTokens } from '../compaction.ts';
import type { Compaction } from '../compaction.ts';
import type { AttachmentRef } from '../attachments.ts';
import { nothingHeard } from '../model-answer.ts';
import { estimateTokens, messageTokens, requestShare } from '../model-window.ts';
import type { ToolRegistry } from '../tools.ts';
import { briefMessage, replyContext } from './model-messages.ts';
import { ThreadStore } from './store.ts';

/** The share of the reply model's window at which Compaction starts. */
const triggerShare = 0.75;

/** Room to leave in a window for the brief. */
const briefRoom = (window: number) => Math.min(2048, window * 0.04);

/** `starts` are the messages a cut can come before: each stored Input with
 * history to cover before it. A reopened image can add a user-role message to
 * a request without starting another Run. */
export function planCompaction(
  messages: ReadonlyArray<ModelMessage>,
  starts: ReadonlyArray<number>,
  fixed: number,
  window: number,
) {
  const sizes = messages.map(messageTokens);
  const total = fixed + sizes.reduce((sum, size) => sum + size, 0);
  if (total < window * triggerShare || starts.length === 0) {
    return { total, keepFrom: 0 };
  }
  // Reserve space for the new brief before filling the remainder from the end.
  let remaining = window * 0.375 - fixed - briefRoom(window);
  let keepFrom = messages.length;
  for (let i = starts.length - 1; i >= 0; i--) {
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
  return (
    estimateTokens(instructions) + (offered.length ? estimateTokens(JSON.stringify(offered)) : 0)
  );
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

const writerTooSmall = ({ provider, model, writerWindow }: Compaction) =>
  `The brief writer’s context window (${writerWindow} tokens for ${provider} / ${model}) is too small to take the next earlier Run. Set compaction.model to a model with a larger window, or correct its entry in compaction.windows.`;

/** One Model call that writes a brief of `input`, committed with `covered`
 * when the brief is usable and makes the Context smaller. */
function writeBrief(
  check: Check,
  input: string,
  covered: {
    readonly through: number;
    readonly next: number;
    readonly refs: ReadonlyArray<AttachmentRef>;
    readonly retained: ReadonlyArray<ModelMessage>;
    readonly total: number;
  },
) {
  return Effect.gen(function* () {
    const { threadId, runId, model, fixed } = check;
    const { through, next, refs, retained, total } = covered;
    const store = yield* ThreadStore;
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
    return { id, error, reduced, messages: [replacement, ...retained] };
  });
}

/**
 * Called after all tool results are in, before starting the reply it prepares.
 * When the writer cannot take all the history to cover, it is covered in
 * passes: each commits a brief that the next one starts from.
 */
export function prepareReply(check: Check) {
  return Effect.gen(function* () {
    const { threadId, runId, model, fixed } = check;
    const store = yield* ThreadStore;
    // The first Input the reply's own plan keeps. No pass covers past it.
    let wanted: number | undefined;
    for (;;) {
      const { history, summary, messages } = yield* replyContext(threadId);
      const offset = summary === null ? 0 : 1;
      // Reports can come before the first Input, and are then a prefix of their own.
      const starts = history.flatMap((row, i) =>
        row.role === 'user' && i > 0 ? [i + offset] : [],
      );
      const plan = planCompaction(messages, starts, fixed, model.window);
      const { total } = plan;
      const unchanged = (reason: string) => (total < model.window ? messages : reason);
      const failed = (error: string | null) =>
        unchanged(
          error
            ? `Compaction failed. ${error} The Thread exceeds the model’s context window. Resolve the Compaction error and try again.`
            : contextTooLarge,
        );
      if (wanted === undefined) {
        if (!plan.keepFrom) {
          return unchanged(contextTooLarge);
        }
        wanted = history[plan.keepFrom - offset].sequence;
      }
      // A failed attempt stays failed through Approval and restart continuations.
      const priorFailure = (yield* store.modelCalls(runId)).find(
        (c) => c.purpose === 'compaction' && c.outcome === 'failed',
      );
      if (priorFailure) {
        return failed(priorFailure.error);
      }
      const keepFrom = history.findIndex((row) => row.sequence === wanted) + offset;
      // The longest prefix of whole Runs whose request the writer can hold.
      // One that covers less than a brief takes would not shrink the Context.
      // The shortest left may fill the window, since there is no other to try.
      const covers = (start: number) =>
        messages.slice(offset, start).reduce((sum, message) => sum + messageTokens(message), 0);
      const wantedCuts = starts.filter((start) => start <= keepFrom);
      const cuts = wantedCuts.slice(
        wantedCuts.findIndex(
          (start) => start === keepFrom || covers(start) > briefRoom(model.writerWindow),
        ),
      );
      let cut = 0;
      let input = '';
      for (const start of cuts.toReversed()) {
        input = JSON.stringify({
          previousBrief: summary,
          history: history.slice(0, start - offset),
        });
        const limit = start === cuts[0] ? model.writerWindow : model.writerWindow * requestShare;
        if (briefRequestTokens(input) <= limit) {
          cut = start - offset;
          break;
        }
      }
      if (!cut) {
        const reason = writerTooSmall(model);
        console.error(`Compaction skipped for Run ${runId}: ${reason}`);
        return unchanged(reason);
      }
      const next = history[cut].sequence;
      const refs = (yield* store.threadAttachments(threadId)).flatMap((row) =>
        row.sequence < next ? row.attachments : [],
      );
      const pass = yield* writeBrief(check, input, {
        through: history[cut - 1].sequence,
        next,
        refs,
        retained: messages.slice(cut + offset),
        total,
      });
      if (pass.error !== null) {
        // The error can be the provider's own text, which stays out of the server log.
        console.error(`Compaction failed for Run ${runId}. Model call ${pass.id} records why.`);
        return failed(pass.error);
      }
      if (next === wanted || pass.reduced < model.window * triggerShare) {
        return pass.reduced < model.window ? pass.messages : contextTooLarge;
      }
    }
  });
}
