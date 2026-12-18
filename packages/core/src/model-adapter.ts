import type { AnyTextAdapter } from '@tanstack/ai';
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';
import { Effect } from 'effect';
import { ConfigError } from './agent-config.ts';
import type { ModelSelection } from './agent-config.ts';

/** Builds the TanStack AI text adapter for a model selection, reading its key from `env`. */
export function textAdapterFor({
  model,
  env,
}: {
  readonly model: ModelSelection;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Effect.Effect<AnyTextAdapter, ConfigError> {
  const apiKey = env[model.apiKeyEnv];
  if (apiKey === undefined || apiKey === '') {
    return Effect.fail(
      new ConfigError({
        message: `The Agent's model key is read from the environment variable ${model.apiKeyEnv}, which is not set or is empty. Set it in the Odin server's environment.`,
      }),
    );
  }
  return Effect.succeed(
    openaiCompatibleText(model.model, {
      baseURL: model.baseURL,
      apiKey,
      api: 'chat-completions',
      // A tool whose schema strict mode cannot describe is still sent, with
      // `strict: false`. Odin decodes every call's arguments against the
      // tool's own input before it runs, so it does not rely on strict mode.
      // TanStack AI warns once per tool definition, and Odin offers new
      // definitions for every Run, so the warning would repeat on each one.
      strictFallbackWarning: false,
    }),
  );
}
