import { resolveAgentIdentity } from '@odin/core';
import type { AgentIdentity, OdinConfig } from '@odin/core';
import { Effect } from 'effect';
import { loadConfig } from './config.ts';

/** The path the Odin server serves a configured avatar file at. */
export const avatarPath = '/api/agent/avatar';

/** How the chat page shows the Agent. A configured avatar file is linked at `avatarPath`. */
export interface PageIdentity {
  readonly name: string;
  readonly initial: string;
  readonly color: string;
  readonly avatarUrl: string | undefined;
}

// One resolution per configuration read, so each warning is logged once.
const resolved = new WeakMap<OdinConfig, Promise<AgentIdentity>>();

/**
 * The Agent's identity, from the configuration the server keeps
 * (docs/configuration.md, "The Agent's identity"). A bad avatar or color is
 * logged and falls back. It is undefined when the configuration cannot be
 * read, so a page still renders.
 */
export const agentIdentity: Effect.Effect<AgentIdentity | undefined> = loadConfig.pipe(
  Effect.flatMap((config) => Effect.promise(() => identityFor(config))),
  Effect.catchTag('ConfigError', () => Effect.succeed(undefined)),
);

function identityFor(config: OdinConfig): Promise<AgentIdentity> {
  let identity = resolved.get(config);
  if (identity === undefined) {
    identity = Effect.runPromise(
      resolveAgentIdentity({ agent: config.agent, cwd: process.cwd() }).pipe(
        Effect.tap(({ warnings }) =>
          Effect.sync(() => {
            for (const warning of warnings) {
              console.error(warning);
            }
          }),
        ),
        Effect.map(({ identity: resolvedIdentity }) => resolvedIdentity),
      ),
    );
    resolved.set(config, identity);
  }
  return identity;
}

/** The identity the chat page renders, without the avatar file's bytes. */
export const pageIdentity: Effect.Effect<PageIdentity | undefined> = agentIdentity.pipe(
  Effect.map((identity) =>
    identity === undefined
      ? undefined
      : {
          name: identity.name,
          initial: identity.initial,
          color: identity.color,
          avatarUrl:
            identity.avatar === undefined
              ? undefined
              : identity.avatar.kind === 'url'
                ? identity.avatar.url
                : avatarPath,
        },
  ),
);

/**
 * Serves the configured avatar file, or 404 when the avatar is a URL, is not
 * set, or fell back, or when the configuration cannot be read. An SVG may hold script, so the response forbids it from
 * running even when the file is opened on its own.
 */
export const respondWithAvatar: Effect.Effect<Response> = agentIdentity.pipe(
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
