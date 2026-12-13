import { ThreadStore, staleSection } from '@odin/core';
import type { OdinConfig } from '@odin/core';
import { Context, Effect } from 'effect';
import { resolveIdentity } from './agent-identity.ts';
import { threadStoreFor } from './chat.ts';
import { loadConfig } from './config.ts';
import { listModels } from './model-list.ts';
import { readEdit, validate } from './settings-input.ts';
import { providers, readSettings } from './settings-store.ts';
import type { SavedSettings } from './settings-store.ts';

function publicSettings(config: OdinConfig, saved: SavedSettings, avatarUrl: string | undefined) {
  const { name, color } = saved.identity;
  return {
    identity: { name, color, avatarUrl },
    revisions: saved.revisions,
    instructions: saved.instructions,
    model: saved.model,
    phrases: saved.phrases,
    providers: providers(config).map((p) => p.name),
  };
}

export function respondToSettings(request?: Request) {
  return Effect.gen(function* () {
    const config = yield* loadConfig;
    const store = Context.get(yield* threadStoreFor(config), ThreadStore);
    if (request) {
      const edit = yield* readEdit(request);
      const saved = yield* readSettings(store);
      // Avoid checking a superseded model. The store checks again at commit.
      if (saved.revisions[edit.section] !== edit.revision) {
        return yield* staleSection();
      }
      const section = yield* validate(edit, saved, config);
      yield* store.execute({
        _tag: 'SaveAgentSection',
        agentId: saved.id,
        revision: edit.revision,
        section,
      });
    }
    const current = yield* readSettings(store);
    const { avatarUrl } = yield* resolveIdentity(current);
    return Response.json(publicSettings(config, current, avatarUrl), {
      headers: { 'Cache-Control': 'no-store' },
    });
  }).pipe(
    Effect.catchTags({
      Refused: (error) =>
        Effect.succeed(
          Response.json({ error: error.message, field: error.field }, { status: 400 }),
        ),
      CommandRejected: (error) =>
        Effect.succeed(Response.json({ error: error.message }, { status: 409 })),
    }),
    Effect.catch((error) =>
      Effect.succeed(Response.json({ error: error.message }, { status: 500 })),
    ),
  );
}

export function respondToModels(request: Request) {
  return Effect.gen(function* () {
    const provider = new URL(request.url).searchParams.get('provider') ?? '';
    const models = yield* listModels(yield* loadConfig, provider);
    return Response.json({ models }, { headers: { 'Cache-Control': 'no-store' } });
  }).pipe(
    Effect.catchTags({
      Refused: (error) =>
        Effect.succeed(
          Response.json({ error: error.message, field: error.field }, { status: 400 }),
        ),
      ConfigError: (error) =>
        Effect.succeed(Response.json({ error: error.message }, { status: 500 })),
    }),
  );
}
