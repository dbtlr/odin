// A Judge stand-in that tests and a child process share: it answers through
// the real Judge request, as a model behind the OpenAI-compatible adapter
// would. No test runner imports here, so a child process can load this file.
import { judgeChat } from '../../src/judge.ts';
import type { Judge } from '../../src/judge.ts';
import { scriptedCompletions } from './chat-completions.ts';
import type { ScriptedReply } from './chat-completions.ts';

/** The model the stand-in Judge's Model calls name. */
export const judgeModel = { provider: 'Default', model: 'judge-model' } as const;

/** A Judge's answer as the model writes it. */
export const judgeAnswer = (verdict: string, reason: string): ScriptedReply => ({
  text: JSON.stringify({ verdict, reason }),
});

/**
 * A Judge that answers `replies` in turn, with `timeoutMs` to answer each.
 * `state.requests` counts the requests it was sent, and `onRequest` runs as
 * each one goes out.
 */
export function standInJudge(
  replies: ReadonlyArray<ScriptedReply>,
  {
    timeoutMs = 5000,
    onRequest,
  }: { readonly timeoutMs?: number; readonly onRequest?: () => void } = {},
) {
  const model = scriptedCompletions(replies);
  const judge: Judge = {
    model: judgeModel,
    timeoutMs,
    chunks: ({ wrapFetch, ...call }) =>
      judgeChat({
        adapter: model.adapter,
        ...call,
        wrapFetch: model.wrapFetch((next) =>
          wrapFetch(async (input, init) => {
            onRequest?.();
            return next(input, init);
          }),
        ),
      }),
  };
  return { judge, state: model.state };
}
