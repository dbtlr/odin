import type { AgentAvatar } from '@odin/core';
import { imageContentType } from '@odin/core/attachments';

const maxBytes = 1024 * 1024;

/**
 * The uploaded avatar in an image data URL, or undefined when it is refused.
 * The leading bytes must show the claimed type, as an Attachment's do, and the
 * avatar adds its own rules: PNG, JPEG or WebP only, a whole file, at most 1 MiB.
 */
export function uploadedAvatar(image: string): AgentAvatar | undefined {
  if (image.length > Math.ceil(maxBytes / 3) * 4 + 32) {
    return undefined;
  }
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-zA-Z0-9+/]+={0,2})$/.exec(image);
  const contentType = match?.[1],
    data = match?.[2];
  if (!contentType || !data) {
    return undefined;
  }
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length > maxBytes || buffer.toString('base64') !== data) {
    return undefined;
  }
  const bytes = new Uint8Array(buffer);
  if (imageContentType(bytes) !== contentType) {
    return undefined;
  }
  if (
    contentType === 'image/png' &&
    (buffer.length < 45 ||
      buffer.toString('ascii', 12, 16) !== 'IHDR' ||
      buffer.toString('ascii', buffer.length - 8, buffer.length - 4) !== 'IEND')
  ) {
    return undefined;
  }
  if (
    contentType === 'image/jpeg' &&
    (buffer.length < 12 || buffer.toString('hex', buffer.length - 2) !== 'ffd9')
  ) {
    return undefined;
  }
  if (
    contentType === 'image/webp' &&
    (buffer.length < 20 ||
      buffer.toString('ascii', 12, 15) !== 'VP8' ||
      buffer.readUInt32LE(4) !== buffer.length - 8)
  ) {
    return undefined;
  }
  return { kind: 'file', contentType, bytes };
}
