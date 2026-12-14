// Runs the Judge's example calls (judge-cases.ts) against the configured
// Judge model, and prints each case, the verdict, the reason and whether it
// matched. It calls a real model, so it runs only on demand, never in
// `pnpm run ready` or CI:
//
//   ODIN_CONFIG=apps/odin/odin.config.json pnpm --filter @odin/core eval:judge
//
// The Judge is the configuration's selection, or else `agent.model` from the
// file. Without the model key it says so and exits cleanly.
import { Effect } from 'effect';
import { configPath, loadOdinConfig } from '../src/agent-config.ts';
import { configuredJudge, consultJudge, judgeSelection } from '../src/judge.ts';
import { judgeExamples } from './judge-cases.ts';

const env = process.env;
// pnpm runs a package script in the package's directory; a relative
// ODIN_CONFIG names a path from where the command was typed.
const path = configPath({ env, cwd: env['INIT_CWD'] ?? process.cwd() });

const program = Effect.gen(function* () {
  const config = yield* loadOdinConfig(path);
  const target = { config, agent: config.agent, provider: 'Default' };
  const { model, endpoint } = judgeSelection(target);
  const keyEnv = endpoint?.apiKeyEnv;
  if (keyEnv === undefined || !env[keyEnv]) {
    yield* Effect.sync(() =>
      process.stdout.write(
        `No model key in ${keyEnv ?? 'the environment'}, so the Judge evaluation did not run. Set it to run the examples against ${model.provider} / ${model.model}.\n`,
      ),
    );
    return;
  }
  const judge = configuredJudge({ ...target, env });
  let matched = 0;
  yield* Effect.sync(() =>
    process.stdout.write(
      `Judge: ${model.provider} / ${model.model}, ${judgeExamples.length} examples\n\n`,
    ),
  );
  for (const [index, example] of judgeExamples.entries()) {
    const { reading } = yield* consultJudge({
      judge,
      judgeCase: example.judgeCase,
      threadId: 'judge-eval',
      runId: `judge-eval-${index + 1}`,
      wrapFetch: (next) => next,
    });
    const match = reading.verdict === example.expected;
    matched += match ? 1 : 0;
    yield* Effect.sync(() =>
      process.stdout.write(
        `${match ? 'match' : 'MISMATCH'}  ${example.name}\n` +
          `  expected ${example.expected}, got ${reading.verdict}${reading.failure === null ? '' : ` (${reading.failure})`}\n` +
          `  reason: ${reading.reason}\n\n`,
      ),
    );
  }
  yield* Effect.sync(() =>
    process.stdout.write(
      `${matched} of ${judgeExamples.length} examples got the expected verdict.\n`,
    ),
  );
});

await Effect.runPromise(
  program.pipe(
    Effect.catchTag('ConfigError', (error) =>
      Effect.sync(() => {
        console.error(error.message);
        process.exitCode = 1;
      }),
    ),
  ),
);
