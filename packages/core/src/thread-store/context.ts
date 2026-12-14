import { createHash } from 'node:crypto';
import { Option, Schema } from 'effect';

// A Context is exactly what one Model call was sent (ADR-0009): the request
// body, split into an envelope and an ordered list of parts: the messages,
// then the tools offered. Each part is
// stored once by its hash, and the bytes of an Attachment inside a part are
// named by content id (ADR-0008), so a Context never copies them. A Context is
// a receipt: nothing reads it to build a request.

/** What a part is: the Agent's instructions, one message, one tool offered, or a whole request kept as one part. */
export type ContextPartKind = 'instructions' | 'message' | 'tool' | 'request';

/** Attachment bytes a part names by content id, written as the request wrote them. */
export interface ContentRef {
  readonly content: string;
  /** `base64` for an image's data, `json-text` for a text file's text inside a JSON string. */
  readonly as: 'base64' | 'json-text';
}

/** A run of the part's text, or Attachment bytes in its place. */
export type Segment = string | ContentRef;

export interface ContextPart {
  readonly kind: ContextPartKind;
  readonly segments: ReadonlyArray<Segment>;
}

/**
 * A request as a Context: `envelope` is the body with empty `messages` and
 * `tools` arrays, `parts` are the messages in order and then the tools, and
 * `parameters` is the body without its messages, tools and model, as JSON. A
 * body that does not split exactly
 * has a null envelope and null parameters, and one `request` part that holds
 * all of it.
 */
export interface RequestContext {
  readonly envelope: string | null;
  readonly parameters: string | null;
  readonly parts: ReadonlyArray<ContextPart>;
}

/** Attachment content the store holds, which a request may carry. */
export interface HeldContent {
  readonly id: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

/** A part as the store keeps it: its segments as JSON, under the hash of that JSON. */
export interface StoredPart {
  readonly hash: string;
  readonly body: string;
}

const utf8 = new TextDecoder();
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));
const isJsonArray = Schema.is(Schema.Array(Schema.Json));

/** The JSON object in `text`, when it holds one. */
function jsonObject(text: string): Schema.JsonObject | undefined {
  const value = Option.getOrUndefined(decodeJson(text));
  if (value === undefined || value === null || typeof value !== 'object' || isJsonArray(value)) {
    return undefined;
  }
  return value;
}

/** How a request writes `content`'s bytes: an image as base64, a text file as escaped JSON text. */
function written(content: HeldContent, as: ContentRef['as']): string {
  return as === 'base64'
    ? Buffer.from(content.bytes).toString('base64')
    : JSON.stringify(utf8.decode(content.bytes)).slice(1, -1);
}

/** Replaces each occurrence of `needle` in the text runs of `segments` with `ref`. */
function nameContent(
  segments: ReadonlyArray<Segment>,
  needle: string,
  ref: ContentRef,
): Array<Segment> {
  return segments.flatMap((segment): Array<Segment> => {
    if (typeof segment !== 'string' || !segment.includes(needle)) {
      return [segment];
    }
    return segment
      .split(needle)
      .flatMap((text, index): Array<Segment> => [
        ...(index === 0 ? [] : [ref]),
        ...(text === '' ? [] : [text]),
      ]);
  });
}

/** A part's text with every held Attachment's bytes named by content id, longest first. */
function segmentsOf(text: string, held: ReadonlyArray<HeldContent>): Array<Segment> {
  const needles = held
    .flatMap((content) => {
      const as = content.contentType.startsWith('image/') ? 'base64' : 'json-text';
      const needle = written(content, as);
      return needle === '' ? [] : [{ needle, ref: { content: content.id, as } as const }];
    })
    .toSorted((a, b) => b.needle.length - a.needle.length);
  return needles.reduce<Array<Segment>>(
    (segments, { needle, ref }) => nameContent(segments, needle, ref),
    [text],
  );
}

/** The request fields whose entries are parts of a Context, in the order the parts follow. */
const listed = ['messages', 'tools'] as const;
type Listed = (typeof listed)[number];

/** `object` with the listed fields it has replaced by `lists`, every field kept in its place. */
function withLists(
  object: Schema.JsonObject,
  lists: Readonly<Record<Listed, ReadonlyArray<Schema.Json>>>,
): Schema.JsonObject {
  return Object.fromEntries(
    Object.entries(object).map(([key, value]) => [
      key,
      key === 'messages' || key === 'tools' ? lists[key] : value,
    ]),
  );
}

/** The body an envelope and its parts' texts make, or undefined when they are not JSON. */
function assemble(
  envelope: string,
  parts: ReadonlyArray<{ readonly kind: ContextPartKind; readonly text: string }>,
): string | undefined {
  const body = jsonObject(envelope);
  const lists: Record<Listed, Array<Schema.Json>> = { messages: [], tools: [] };
  for (const { kind, text } of parts) {
    const value = Option.getOrUndefined(decodeJson(text));
    if (value === undefined) {
      return undefined;
    }
    lists[kind === 'tool' ? 'tools' : 'messages'].push(value);
  }
  return body === undefined ? undefined : JSON.stringify(withLists(body, lists));
}

/** Splits a request body into a Context, naming the bytes of each Attachment in `held` by content id. */
export function contextOfRequest(body: string, held: ReadonlyArray<HeldContent>): RequestContext {
  const whole: RequestContext = {
    envelope: null,
    parameters: null,
    parts: [{ kind: 'request', segments: segmentsOf(body, held) }],
  };
  const parsed = jsonObject(body);
  const messages = parsed?.['messages'];
  const tools = parsed?.['tools'] ?? [];
  if (
    parsed === undefined ||
    messages === undefined ||
    !isJsonArray(messages) ||
    !isJsonArray(tools)
  ) {
    return whole;
  }
  const envelope = JSON.stringify(withLists(parsed, { messages: [], tools: [] }));
  const parts = [
    ...messages.map((message) => {
      const text = JSON.stringify(message);
      const kind: ContextPartKind =
        jsonObject(text)?.['role'] === 'system' ? 'instructions' : 'message';
      return { kind, text };
    }),
    ...tools.map((tool) => ({ kind: 'tool' as const, text: JSON.stringify(tool) })),
  ];
  // Only a body that the split reproduces exactly is split.
  if (assemble(envelope, parts) !== body) {
    return whole;
  }
  const parameters = Object.fromEntries(
    Object.entries(parsed).filter(([key]) => !['messages', 'tools', 'model'].includes(key)),
  );
  return {
    envelope,
    parameters: JSON.stringify(parameters),
    parts: parts.map(({ kind, text }) => ({ kind, segments: segmentsOf(text, held) })),
  };
}

/**
 * The exact request body a Context records, with Attachment bytes from
 * `content`, or undefined when a part names content that `content` lacks.
 */
export function requestOfContext(
  context: Pick<RequestContext, 'envelope' | 'parts'>,
  content: ReadonlyMap<string, HeldContent>,
): string | undefined {
  const texts: Array<{ kind: ContextPartKind; text: string }> = [];
  for (const { kind, segments } of context.parts) {
    let text = '';
    for (const segment of segments) {
      const held = typeof segment === 'string' ? undefined : content.get(segment.content);
      if (typeof segment !== 'string' && held === undefined) {
        return undefined;
      }
      text +=
        held === undefined || typeof segment === 'string' ? segment : written(held, segment.as);
    }
    texts.push({ kind, text });
  }
  return context.envelope === null
    ? texts.map(({ text }) => text).join('')
    : assemble(context.envelope, texts);
}

/** A part's stored body and the hash it is stored under, so equal parts are stored once. */
export function storedPart(part: ContextPart): StoredPart {
  const body = JSON.stringify(part.segments);
  return { hash: createHash('sha256').update(body).digest('hex'), body };
}
