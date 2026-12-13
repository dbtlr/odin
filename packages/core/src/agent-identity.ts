import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { Effect } from 'effect';
import type { AgentConfig } from './agent-config.ts';

/** The content type of each avatar file extension the chat page can show. */
const avatarContentTypes = new Map([
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
]);

/** Where the chat page gets the Agent's avatar image. */
export type AgentAvatar =
  | { readonly kind: 'url'; readonly url: string }
  | {
      readonly kind: 'file';
      readonly contentType: string;
      readonly bytes: Uint8Array<ArrayBuffer>;
    };

/** How the chat page shows the Agent: its name, its avatar or initial. */
export interface AgentIdentity {
  readonly name: string;
  /** The first letter of the name, shown when there is no avatar. */
  readonly initial: string;
  readonly avatar: AgentAvatar | undefined;
}

/** An identity, and a warning for each configured value that fell back. */
export interface ResolvedAgentIdentity {
  readonly identity: AgentIdentity;
  readonly warnings: ReadonlyArray<string>;
}

/**
 * Resolves the Agent's identity from its configuration, reading an avatar
 * file against `cwd`. It never fails: a bad avatar becomes a warning
 * that names the field and the fix, and the identity takes the fallback.
 */
export function resolveAgentIdentity({
  agent,
  cwd,
}: {
  readonly agent: Pick<AgentConfig, 'name' | 'avatar'>;
  readonly cwd: string;
}): Effect.Effect<ResolvedAgentIdentity> {
  return Effect.gen(function* () {
    const avatar = agent.avatar === undefined ? undefined : yield* resolveAvatar(agent.avatar, cwd);
    const warnings = avatar?._tag === 'Warning' ? [avatar.message] : [];
    return {
      identity: {
        name: agent.name,
        initial: initialOf(agent.name),
        avatar: avatar?._tag === 'Ok' ? avatar.value : undefined,
      },
      warnings,
    };
  });
}

type Checked<A> =
  | { readonly _tag: 'Ok'; readonly value: A }
  | { readonly _tag: 'Warning'; readonly message: string };

const ok = <A>(value: A): Checked<A> => ({ _tag: 'Ok', value });
const warning = <A>(message: string): Checked<A> => ({ _tag: 'Warning', message });

function resolveAvatar(value: string, cwd: string): Effect.Effect<Checked<AgentAvatar>> {
  if (/^https?:\/\//i.test(value)) {
    return Effect.succeed(
      URL.canParse(value)
        ? ok({ kind: 'url', url: value })
        : warning(`agent.avatar is not a valid URL: ${value}. Showing the initial instead.`),
    );
  }
  const path = resolve(cwd, value);
  const contentType = avatarContentTypes.get(extname(path).toLowerCase());
  if (contentType === undefined) {
    return Effect.succeed(
      warning(
        `agent.avatar must be an image file named .svg, .png, .webp, .jpg, or .jpeg, or an http or https URL: ${path}. Showing the initial instead.`,
      ),
    );
  }
  return Effect.tryPromise({ try: () => readFile(path), catch: (cause) => cause }).pipe(
    Effect.match({
      onSuccess: (bytes): Checked<AgentAvatar> =>
        ok({ kind: 'file', contentType, bytes: new Uint8Array(bytes) }),
      onFailure: (error) =>
        warning(
          `agent.avatar could not be read at ${path}: ${String(error)}. Check the path, which resolves against the server's working directory. Showing the initial instead.`,
        ),
    }),
  );
}

/** The first letter of a name, capitalized, past any leading space. */
function initialOf(name: string): string {
  const [first] = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name.trim());
  return (first?.segment ?? '').toLocaleUpperCase();
}
