// The acceptance rules for chat Attachments (docs/thread-store.md, "Attachment
// content"), shared by the Odin server and the chat page. Browser-safe: pure
// functions over bytes, with no Effect, Node or Buffer.

export const maxAttachments = 4;
export const maxImageBytes = 5 * 1024 * 1024;
export const maxTextBytes = 200 * 1024;
export const inlineTextLimit = 8192;
export type ImageContentType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export const textContentType = 'text/plain; charset=utf-8';

/** What one Attachment is, as an Input and an event name it. */
export interface AttachmentRef {
  /** The content id: the lowercase hex SHA-256 of the bytes. */
  readonly id: string;
  readonly name: string;
  /** An `ImageContentType` or `textContentType`. */
  readonly contentType: string;
  /** The size in bytes. */
  readonly size: number;
}

export type Classified =
  | {
      readonly ok: true;
      readonly name: string;
      readonly contentType: string;
      readonly kind: 'image' | 'text';
    }
  | { readonly ok: false; readonly reason: string };

export const tooManyAttachments = `A message can carry ${maxAttachments} attachments.`;

const badName = "A file's name can't be used. Rename it and attach it again.";

/** The extensions whose files are meant as text, so a bad encoding gets its own refusal. */
const textExtensions = new Set(
  'txt md log csv tsv json yaml yml toml xml html css js ts tsx jsx py go rs sh sql ini conf env'.split(
    ' ',
  ),
);

function startsWith(bytes: Uint8Array, prefix: ReadonlyArray<number>, at = 0): boolean {
  return bytes.length >= at + prefix.length && prefix.every((value, i) => bytes[at + i] === value);
}

const asciiCodes = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

/** The image type the leading bytes show (PNG, JPEG, WebP or GIF), or undefined. */
export function imageContentType(bytes: Uint8Array): ImageContentType | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  if (startsWith(bytes, asciiCodes('RIFF')) && startsWith(bytes, asciiCodes('WEBP'), 8)) {
    return 'image/webp';
  }
  if (startsWith(bytes, asciiCodes('GIF87a')) || startsWith(bytes, asciiCodes('GIF89a'))) {
    return 'image/gif';
  }
  return undefined;
}

/** The file name without any directory, or undefined when it breaks the name rule. */
export function attachmentName(raw: string): string | undefined {
  const name = raw.slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1);
  const length = Array.from(name).length;
  return length >= 1 && length <= 255 && !/\p{Cc}/u.test(name) ? name : undefined;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

function isUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) {
    return false;
  }
  try {
    utf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function hasTextExtension(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot !== -1 && textExtensions.has(name.slice(dot + 1).toLowerCase());
}

/**
 * Applies the acceptance rules to one file. The bytes decide the kind: bytes
 * that begin as an image are an image, and otherwise the text rule applies.
 * `agentName` names the Agent in the refusal for an unsupported file.
 */
export function classifyAttachment(
  rawName: string,
  bytes: Uint8Array,
  agentName: string,
): Classified {
  const name = attachmentName(rawName);
  if (name === undefined) {
    return { ok: false, reason: badName };
  }
  const size = formatSize(bytes.length);
  const image = imageContentType(bytes);
  if (image !== undefined) {
    return bytes.length > maxImageBytes
      ? { ok: false, reason: `${name} is ${size}. Images can be up to 5 MB.` }
      : { ok: true, name, contentType: image, kind: 'image' };
  }
  if (isUtf8Text(bytes)) {
    return bytes.length > maxTextBytes
      ? { ok: false, reason: `${name} is ${size}. Text files can be up to 200 KB.` }
      : { ok: true, name, contentType: textContentType, kind: 'text' };
  }
  if (bytes.length <= maxTextBytes && hasTextExtension(name)) {
    return { ok: false, reason: `${name} can't be attached. Text files must be UTF-8 text.` };
  }
  return {
    ok: false,
    reason: `${name} can't be attached. ${agentName} takes images and text files.`,
  };
}

const sizeUnits = ['KB', 'MB', 'GB'] as const;

/** A size for people: "412 bytes", "1.2 MB", "38 KB". Base 1024, one decimal below 10. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  }
  let value = bytes / 1024;
  let unit = 0;
  while (Math.round(value) >= 1024 && unit < sizeUnits.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = value < 9.95 ? value.toFixed(1) : String(Math.round(value));
  return `${shown} ${sizeUnits[unit]}`;
}

/** The read route for a content id. */
export function attachmentUrl(id: string): string {
  return `/api/attachments/${id}`;
}

/** Whether `value` is a content id: 64 lowercase hex characters. */
export function isContentId(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}
