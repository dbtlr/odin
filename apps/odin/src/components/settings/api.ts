// The browser side of the Agent settings API (docs/thread-store.md, "Agent settings").
import { Schema } from 'effect';
import type { PageIdentity } from '../../server/agent-identity.ts';
import type { Phrases } from './phrases.ts';

export const sections = ['identity', 'instructions', 'model', 'phrases'] as const;
export type Section = (typeof sections)[number];

const phrase = Schema.Array(Schema.String);
const AgentSettingsSchema = Schema.Struct({
  providers: Schema.Array(Schema.String),
  revisions: Schema.Struct({
    identity: Schema.String,
    instructions: Schema.String,
    model: Schema.String,
    phrases: Schema.String,
  }),
  identity: Schema.Struct({
    name: Schema.String,
    color: Schema.String,
    avatarUrl: Schema.optional(Schema.String),
  }),
  instructions: Schema.String,
  model: Schema.Struct({
    provider: Schema.String,
    model: Schema.String,
    checkedAt: Schema.optional(Schema.String),
  }),
  phrases: Schema.Struct({
    thinking: phrase,
    replying: phrase,
    waiting: phrase,
    'waiting.approval': phrase,
    'waiting.question': phrase,
    'waiting.secret': phrase,
  }),
});
export type AgentSettings = typeof AgentSettingsSchema.Type;
const decodeSettings = Schema.decodeUnknownSync(AgentSettingsSchema);
const decodeModels = Schema.decodeUnknownSync(
  Schema.Struct({ models: Schema.Array(Schema.String) }),
);
const isProblem = Schema.is(
  Schema.Struct({ error: Schema.String, field: Schema.optional(Schema.String) }),
);

export interface IdentityValue {
  readonly name: string;
  readonly color: string;
  /** A replacement image as a data URL. Omitted, the saved image stays. */
  readonly image?: string;
}
export interface ModelValue {
  readonly provider: string;
  readonly model: string;
}
export interface SectionValues {
  readonly identity: IdentityValue;
  readonly instructions: string;
  readonly model: ModelValue;
  readonly phrases: Phrases;
}

/** What a section's editor starts from: the saved value without server-owned fields. */
export function savedValue<S extends Section>(
  settings: AgentSettings,
  section: S,
): SectionValues[S] {
  const values: SectionValues = {
    identity: { name: settings.identity.name, color: settings.identity.color },
    instructions: settings.instructions,
    model: { provider: settings.model.provider, model: settings.model.model },
    phrases: settings.phrases,
  };
  return values[section];
}

const unreachable = 'Could not reach the Odin server. Check the connection and try again.';

async function problemOf(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  return isProblem(body)
    ? body
    : { error: `The server returned ${response.status}. Try again.`, field: undefined };
}

export async function fetchSettings(signal?: AbortSignal): Promise<AgentSettings> {
  const response = await fetch('/api/agent/settings', { signal, cache: 'no-store' });
  if (!response.ok) {
    throw new Error((await problemOf(response)).error);
  }
  return decodeSettings(await response.json());
}

export async function fetchModels(
  provider: string,
  signal?: AbortSignal,
): Promise<ReadonlyArray<string>> {
  const response = await fetch('/api/agent/models?provider=' + encodeURIComponent(provider), {
    signal,
  }).catch(() => {
    throw new Error(unreachable);
  });
  if (!response.ok) {
    throw new Error((await problemOf(response)).error);
  }
  return decodeModels(await response.json()).models;
}

export type SaveOutcome =
  | { readonly kind: 'saved'; readonly settings: AgentSettings }
  | { readonly kind: 'stale'; readonly error: string }
  | { readonly kind: 'refused'; readonly error: string; readonly field?: string }
  | { readonly kind: 'unreachable'; readonly error: string };

export async function saveSection<S extends Section>(
  section: S,
  revision: string,
  value: SectionValues[S],
): Promise<SaveOutcome> {
  let response: Response;
  try {
    response = await fetch('/api/agent/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ section, revision, value }),
    });
  } catch {
    return { kind: 'unreachable', error: unreachable };
  }
  if (response.ok) {
    try {
      return { kind: 'saved', settings: decodeSettings(await response.json()) };
    } catch {
      return { kind: 'unreachable', error: 'The server sent settings this page cannot read.' };
    }
  }
  const { error, field } = await problemOf(response);
  if (response.status === 409) {
    return { kind: 'stale', error };
  }
  return field === undefined ? { kind: 'refused', error } : { kind: 'refused', error, field };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function initialOf(name: string) {
  const [first] = graphemes.segment(name.trim());
  return (first?.segment ?? '').toLocaleUpperCase();
}

/** The avatar's address. The server's own route gains the revision, so a new image shows at once. */
export function avatarUrlOf(settings: AgentSettings) {
  const url = settings.identity.avatarUrl;
  return url?.startsWith('/')
    ? `${url}${url.includes('?') ? '&' : '?'}revision=${encodeURIComponent(settings.revisions.identity)}`
    : url;
}

export function pageIdentityOf(settings: AgentSettings): PageIdentity {
  return {
    name: settings.identity.name,
    initial: initialOf(settings.identity.name),
    color: settings.identity.color,
    avatarUrl: avatarUrlOf(settings),
  };
}
