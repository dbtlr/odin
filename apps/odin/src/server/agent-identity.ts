import { resolveAgentIdentity, ThreadStore } from '@odin/core';
import { Context, Effect } from 'effect';
import { loadConfig } from './config.ts';
import { threadStoreFor } from './chat.ts';
import { readSettings } from './settings-store.ts';
import type { SavedSettings } from './settings-store.ts';
import { uploadedAvatar } from './avatar-upload.ts';

/** The path the Odin server serves a configured avatar file at. */
export const avatarPath = '/api/agent/avatar';

/** How the chat page shows the Agent. A configured avatar file is linked at `avatarPath`. */
export interface PageIdentity {
  readonly name: string;
  readonly initial: string;
  readonly color: string;
  readonly avatarUrl: string | undefined;
}

function avatarUrl(saved: SavedSettings) {
  const { image, avatar } = saved.identity;
  if (image) {
    return avatarPath + '?revision=' + encodeURIComponent(saved.revisions.identity);
  }
  if (!avatar) {
    return undefined;
  }
  return /^https?:/i.test(avatar) ? avatar : avatarPath;
}

export function resolveIdentity(saved: SavedSettings) {
  return Effect.gen(function* () {
    const { identity, warnings } = yield* resolveAgentIdentity({
      agent: saved.identity,
      cwd: process.cwd(),
    });
    for (const warning of warnings) {
      console.error(warning);
    }
    const avatar = saved.identity.image ? uploadedAvatar(saved.identity.image) : identity.avatar;
    return { ...identity, avatar, avatarUrl: avatar ? avatarUrl(saved) : undefined };
  });
}

const savedIdentity = Effect.gen(function* () {
  const config = yield* loadConfig;
  const store = Context.get(yield* threadStoreFor(config), ThreadStore);
  const saved = yield* readSettings(store);
  return yield* resolveIdentity(saved);
}).pipe(
  Effect.catchTags({
    ConfigError: () => Effect.succeed(undefined),
    StoreError: () => Effect.succeed(undefined),
  }),
);

export const pageIdentity: Effect.Effect<PageIdentity | undefined> = savedIdentity.pipe(
  Effect.map(
    (identity) =>
      identity && {
        name: identity.name,
        initial: identity.initial,
        color: identity.color,
        avatarUrl: identity.avatarUrl,
      },
  ),
);

/**
 * Serves the configured avatar file, or 404 when the avatar is a URL, is not
 * set, or fell back, or when the configuration cannot be read. An SVG may hold script, so the response forbids it from
 * running even when the file is opened on its own.
 */
export const respondWithAvatar: Effect.Effect<Response> = savedIdentity.pipe(
  Effect.map((identity) => {
    const avatar = identity?.avatar;
    if (avatar?.kind !== 'file') {
      return new Response('No avatar file is configured.', { status: 404 });
    }
    return new Response(avatar.bytes, {
      headers: {
        'content-type': avatar.contentType,
        'cache-control': 'no-cache',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'x-content-type-options': 'nosniff',
      },
    });
  }),
);
