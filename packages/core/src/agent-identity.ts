import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { Effect } from 'effect';
import type { AgentConfig } from './agent-config.ts';

/**
 * The Agent's identity color when none is configured, or the configured one
 * is bad. It is the `agent` token's value in the chat UI's draft design.
 */
export const defaultAgentColor = '#3B32C4';

// The contrast floors for the Agent's color (docs/configuration.md, "The
// Agent's identity"). The column and the initial's colors are provisional,
// and themes will replace them.
const columnColor = '#FDFAF9';
const onAgentColor = '#FFFFFF';
const columnFloor = 3;
const onAgentFloor = 4.5;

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

/** How the chat page shows the Agent: its name, its avatar or initial, and its color. */
export interface AgentIdentity {
  readonly name: string;
  /** The first letter of the name, shown when there is no avatar. */
  readonly initial: string;
  /** A hex color that meets both contrast floors. */
  readonly color: string;
  readonly avatar: AgentAvatar | undefined;
}

/** An identity, and a warning for each configured value that fell back. */
export interface ResolvedAgentIdentity {
  readonly identity: AgentIdentity;
  readonly warnings: ReadonlyArray<string>;
}

/**
 * Resolves the Agent's identity from its configuration, reading an avatar
 * file against `cwd`. It never fails: a bad avatar or color becomes a warning
 * that names the field and the fix, and the identity takes the fallback.
 */
export function resolveAgentIdentity({
  agent,
  cwd,
}: {
  readonly agent: Pick<AgentConfig, 'name' | 'color' | 'avatar'>;
  readonly cwd: string;
}): Effect.Effect<ResolvedAgentIdentity> {
  return Effect.gen(function* () {
    const avatar = agent.avatar === undefined ? undefined : yield* resolveAvatar(agent.avatar, cwd);
    const color = agent.color === undefined ? undefined : checkColor(agent.color);
    const warnings = [avatar, color].flatMap((result) =>
      result?._tag === 'Warning' ? [result.message] : [],
    );
    return {
      identity: {
        name: agent.name,
        initial: initialOf(agent.name),
        color: color?._tag === 'Ok' ? color.value : defaultAgentColor,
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

export function checkColor(value: string): Checked<string> {
  if (!/^#(?:[\dA-Fa-f]{3}|[\dA-Fa-f]{6})$/.test(value)) {
    return warning(
      `agent.color must be a hex color of three or six digits, such as ${defaultAgentColor}: ${JSON.stringify(value)}. Using ${defaultAgentColor} instead.`,
    );
  }
  const onColumn = contrastRatio(value, columnColor);
  const underInitial = contrastRatio(onAgentColor, value);
  const misses = [
    onColumn < columnFloor
      ? `${formatRatio(onColumn)} against the column ${columnColor}, below ${columnFloor}:1`
      : [],
    underInitial < onAgentFloor
      ? `${formatRatio(underInitial)} for white text on it, below ${onAgentFloor}:1`
      : [],
  ].flat();
  return misses.length === 0
    ? ok(value)
    : warning(
        `agent.color ${value} is too hard to read: ${misses.join('; ')}. Choose a darker color. Using ${defaultAgentColor} instead.`,
      );
}

function formatRatio(ratio: number): string {
  return `${ratio.toFixed(2)}:1`;
}

/** The WCAG 2 contrast ratio between two hex colors of three or six digits. */
export function contrastRatio(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)].toSorted((a, b) => b - a);
  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
}

/** The WCAG 2 relative luminance of a hex color. */
function luminance(hex: string): number {
  const digits = hex.slice(1);
  const full = digits.length === 3 ? digits.replaceAll(/./g, '$&$&') : digits;
  const [red, green, blue] = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(full.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}

/** The first letter of a name, capitalized, past any leading space. */
function initialOf(name: string): string {
  const [first] = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name.trim());
  return (first?.segment ?? '').toLocaleUpperCase();
}
