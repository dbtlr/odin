import { createHash } from 'node:crypto';
import type { AttachmentInput, ThreadMessage } from '@odin/core';
import {
  attachmentUrl,
  classifyAttachment,
  isContentId,
  maxAttachments,
  tooManyAttachments,
} from '@odin/core/attachments';
import { Option, Schema } from 'effect';

// The parts of a chat Input (docs/thread-store.md, "A chat message"): text
// parts, then up to four attachment parts, each new with its bytes as base64
// or stored, named by the route that reads it.

/** The outcome of reading a request: the value, or the sentence that refuses it. */
export type Checked<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: string };

/** One attachment part as the request gave it, before its bytes are checked. */
type AttachmentPart =
  | { readonly kind: 'new'; readonly name: string; readonly base64: string }
  | { readonly kind: 'stored'; readonly name: string; readonly id: string };

/** A user message's text and attachment parts, in order. */
export interface UserContent {
  readonly text: string;
  readonly attachments: ReadonlyArray<AttachmentPart>;
}

const unreadable = "An attachment couldn't be read. Attach it again.";
const otherPart = 'A message can hold only text, images and text files.';
const storedPrefix = attachmentUrl('');

const refuse = (reason: string): Checked<never> => ({ ok: false, reason });

// TanStack AI's text parts carry their text in `content`; AG-UI text parts
// that pass through unconverted carry it in `text`.
const TextPart = Schema.Union([
  Schema.Struct({ type: Schema.Literal('text'), content: Schema.String }),
  Schema.Struct({ type: Schema.Literal('text'), text: Schema.String }),
]);
const AttachmentPartShape = Schema.Struct({
  type: Schema.Literals(['image', 'document']),
  source: Schema.Struct({ type: Schema.Literals(['data', 'url']), value: Schema.String }),
  metadata: Schema.Struct({ name: Schema.String }),
});
const decodeParts = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));
const decodeText = Schema.decodeUnknownOption(TextPart);
const decodeAttachment = Schema.decodeUnknownOption(AttachmentPartShape);
const decodeTyped = Schema.decodeUnknownOption(Schema.Struct({ type: Schema.String }));

function attachmentPart(part: typeof AttachmentPartShape.Type): Checked<AttachmentPart> {
  const { source, metadata } = part;
  if (source.type === 'data') {
    return { ok: true, value: { kind: 'new', name: metadata.name, base64: source.value } };
  }
  const id = source.value.slice(storedPrefix.length);
  return source.value.startsWith(storedPrefix) && isContentId(id)
    ? { ok: true, value: { kind: 'stored', name: metadata.name, id } }
    : refuse(unreadable);
}

/** Reads a user message's content: a string, or an array of parts. */
export function userContent(content: unknown): Checked<UserContent> {
  if (typeof content === 'string') {
    return { ok: true, value: { text: content, attachments: [] } };
  }
  const parts = decodeParts(content);
  if (Option.isNone(parts)) {
    return refuse(otherPart);
  }
  const texts: Array<string> = [];
  const attachments: Array<AttachmentPart> = [];
  for (const part of parts.value) {
    const text = decodeText(part);
    if (Option.isSome(text)) {
      texts.push('content' in text.value ? text.value.content : text.value.text);
      continue;
    }
    const type = Option.getOrUndefined(decodeTyped(part))?.type;
    if (type !== 'image' && type !== 'document') {
      return refuse(otherPart);
    }
    const shaped = decodeAttachment(part);
    const attachment = Option.isSome(shaped) ? attachmentPart(shaped.value) : refuse(unreadable);
    if (!attachment.ok) {
      return attachment;
    }
    attachments.push(attachment.value);
  }
  if (attachments.length > maxAttachments) {
    return refuse(tooManyAttachments);
  }
  return { ok: true, value: { text: texts.join(''), attachments } };
}

/** Strict base64: undefined unless the value is the canonical encoding of its bytes. */
function decodeBase64(value: string): Uint8Array | undefined {
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? new Uint8Array(bytes) : undefined;
}

/**
 * Checks each attachment against the acceptance rules and gives the Receive
 * Input attachments. The bytes decide a new attachment's kind; the part's
 * type and claimed type are ignored. `agentName` names the Agent in a refusal.
 */
export function attachmentInputs(
  parts: ReadonlyArray<AttachmentPart>,
  agentName: string,
): Checked<ReadonlyArray<AttachmentInput>> {
  const inputs: Array<AttachmentInput> = [];
  for (const part of parts) {
    if (part.kind === 'stored') {
      // Stored content was checked when it arrived; only its new name needs the
      // name rule, which is all that can refuse an empty file.
      const named = classifyAttachment(part.name, new Uint8Array(), agentName);
      if (!named.ok) {
        return named;
      }
      inputs.push({ kind: 'stored', id: part.id, name: named.name });
      continue;
    }
    const bytes = decodeBase64(part.base64);
    if (bytes === undefined) {
      return refuse(unreadable);
    }
    const checked = classifyAttachment(part.name, bytes, agentName);
    if (!checked.ok) {
      return checked;
    }
    const id = createHash('sha256').update(bytes).digest('hex');
    const { name, contentType } = checked;
    inputs.push({ kind: 'new', ref: { id, name, contentType, size: bytes.length }, bytes });
  }
  return { ok: true, value: inputs };
}

/**
 * A stored message as a loaded Thread shows it: one text part, then a stored
 * attachment part for each attachment.
 */
export function snapshotParts({ text, attachments }: ThreadMessage) {
  return [
    { type: 'text', content: text },
    ...attachments.map(({ id, name, contentType }) => ({
      type: contentType.startsWith('image/') ? 'image' : 'document',
      source: { type: 'url', value: attachmentUrl(id) },
      metadata: { name },
    })),
  ];
}
