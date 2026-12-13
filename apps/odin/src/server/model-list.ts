import type { OdinConfig } from '@odin/core';
import { Data, Effect, Schema } from 'effect';
import { providers } from './settings-store.ts';

export class Refused extends Data.TaggedError('Refused')<{
  readonly message: string;
  readonly field?: string;
}> {}

const catalog = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.Array(Schema.Struct({ id: Schema.NonEmptyString })),
  }),
);

export function listModels(config: OdinConfig, name: string) {
  return Effect.gen(function* () {
    const provider = providers(config).find((item) => item.name === name);
    if (!provider) {
      return yield* new Refused({
        field: 'provider',
        message: 'Choose a provider configured on this server.',
      });
    }
    const key = process.env[provider.apiKeyEnv];
    if (!key) {
      return yield* new Refused({
        field: 'provider',
        message: 'Set the provider key on the server and restart, or choose another provider.',
      });
    }
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(provider.baseURL.replace(/\/+$/, '') + '/models', {
          headers: { Authorization: 'Bearer ' + key },
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          redirect: 'error',
          cache: 'no-store',
        });
        if (!response.ok) {
          throw new Error('Listing failed');
        }
        const { data } = catalog(await response.json());
        return [...new Set(data.map((item) => item.id))];
      },
      catch: () =>
        new Refused({
          field: 'provider',
          message:
            'Could not read the model list. Check the provider and key or choose another provider.',
        }),
    });
  });
}
