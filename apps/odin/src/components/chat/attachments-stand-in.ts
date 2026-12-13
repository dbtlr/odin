// A local copy of `@odin/core/attachments` until that module lands; import it
// only through attachment-rules.ts.
export const maxAttachments = 4;
export const maxImageBytes = 5 * 1024 * 1024;
export const maxTextBytes = 200 * 1024;
export type ImageContentType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export const textContentType = 'text/plain; charset=utf-8';

export interface AttachmentRef {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}

export interface ExchangeAttachment extends AttachmentRef {
  readonly url: string;
}

function startsWith(bytes: Uint8Array, prefix: ReadonlyArray<number>, offset = 0) {
  return prefix.every((byte, index) => bytes[offset + index] === byte);
}

export function imageContentType(bytes: Uint8Array): ImageContentType | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return 'image/webp';
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return 'image/gif';
  }
  return undefined;
}

export function attachmentName(raw: string): string | undefined {
  const name = raw.split(/[\\/]/).at(-1) ?? '';
  const length = Array.from(name).length;
  // eslint-disable-next-line no-control-regex
  return length >= 1 && length <= 255 && !/[\u0000-\u001f\u007f-\u009f]/.test(name)
    ? name
    : undefined;
}

export type Classified =
  | {
      readonly ok: true;
      readonly name: string;
      readonly contentType: string;
      readonly kind: 'image' | 'text';
    }
  | { readonly ok: false; readonly reason: string };

const textExtensions = new Set(
  'txt md log csv tsv json yaml yml toml xml html css js ts tsx jsx py go rs sh sql ini conf env'.split(
    ' ',
  ),
);

function isText(bytes: Uint8Array) {
  if (bytes.includes(0)) {
    return false;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function classifyAttachment(
  rawName: string,
  bytes: Uint8Array,
  agentName: string,
): Classified {
  const name = attachmentName(rawName);
  if (!name) {
    return { ok: false, reason: "A file's name can't be used. Rename it and attach it again." };
  }
  const image = imageContentType(bytes);
  if (image) {
    return bytes.length > maxImageBytes
      ? { ok: false, reason: `${name} is ${formatSize(bytes.length)}. Images can be up to 5 MB.` }
      : { ok: true, name, contentType: image, kind: 'image' };
  }
  const unsupported = `${name} can't be attached. ${agentName} takes images and text files.`;
  if (isText(bytes)) {
    return bytes.length > maxTextBytes
      ? {
          ok: false,
          reason: `${name} is ${formatSize(bytes.length)}. Text files can be up to 200 KB.`,
        }
      : { ok: true, name, contentType: textContentType, kind: 'text' };
  }
  const extension = name.includes('.') ? name.split('.').at(-1)!.toLowerCase() : '';
  return {
    ok: false,
    reason:
      bytes.length <= maxTextBytes && textExtensions.has(extension)
        ? `${name} can't be attached. Text files must be UTF-8 text.`
        : unsupported,
  };
}

export const tooManyAttachments = `A message can carry ${maxAttachments} attachments.`;

export function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} bytes`;
  }
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / 1024 / 1024, 'MB'];
  const shown = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${shown} ${unit}`;
}

export function attachmentUrl(id: string): string {
  return `/api/attachments/${id}`;
}

export function isContentId(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}
