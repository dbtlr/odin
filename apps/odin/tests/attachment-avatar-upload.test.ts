import { expect, test } from 'vite-plus/test';
import { uploadedAvatar } from '../src/server/avatar-upload.ts';

// The avatar upload shares its leading-byte check with chat Attachments and
// keeps its own stricter rules: the claimed type must match the bytes, only
// PNG, JPEG and WebP, whole files with their trailers, and at most 1 MiB.

const hex = (value: string) => Buffer.from(value.replaceAll(' ', ''), 'hex');
const ascii = (value: string) => Buffer.from(value, 'latin1');

function png(length = 45): Buffer {
  const head = Buffer.concat([hex('89504e470d0a1a0a 0000000d'), ascii('IHDR')]);
  const tail = Buffer.concat([ascii('IEND'), hex('ae426082')]);
  return Buffer.concat([head, Buffer.alloc(length - head.length - tail.length), tail]);
}
const jpeg = Buffer.concat([hex('ffd8ffe0'), Buffer.alloc(8), hex('ffd9')]);
function webp(sizeField?: number): Buffer {
  const body = Buffer.concat([ascii('WEBPVP8 '), Buffer.alloc(12)]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(sizeField ?? body.length);
  return Buffer.concat([ascii('RIFF'), size, body]);
}
const gif = Buffer.concat([ascii('GIF89a'), Buffer.alloc(40)]);

const dataUrl = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString('base64')}`;

test.each([
  ['image/png', png()],
  ['image/jpeg', jpeg],
  ['image/webp', webp()],
])('a whole %s file is accepted with its claimed type', (type, bytes) => {
  expect(uploadedAvatar(dataUrl(type, bytes))).toEqual({
    kind: 'file',
    contentType: type,
    bytes: new Uint8Array(bytes),
  });
});

test.each([
  ['PNG bytes claimed as JPEG', 'image/jpeg', png()],
  ['JPEG bytes claimed as PNG', 'image/png', jpeg],
  ['a GIF, even claimed as one', 'image/gif', gif],
  ['a GIF claimed as PNG', 'image/png', gif],
  [
    'a PNG with no IHDR chunk first',
    'image/png',
    Buffer.concat([hex('89504e470d0a1a0a'), Buffer.alloc(40)]),
  ],
  ['a PNG with no IEND trailer', 'image/png', png().subarray(0, 44)],
  ['a JPEG with no end marker', 'image/jpeg', jpeg.subarray(0, jpeg.length - 1)],
  ['a WebP whose RIFF size is wrong', 'image/webp', webp(99)],
  [
    'a RIFF WebP that is not VP8',
    'image/webp',
    Buffer.concat([ascii('RIFF'), hex('14000000'), ascii('WEBPXXXX'), Buffer.alloc(12)]),
  ],
  ['text', 'image/png', ascii('not an image at all, just some text here')],
])('%s is refused', (_case, type, bytes) => {
  expect(uploadedAvatar(dataUrl(type, bytes))).toBeUndefined();
});

test('an image over 1 MiB is refused', () => {
  expect(uploadedAvatar(dataUrl('image/png', png(1024 * 1024)))).toBeDefined();
  expect(uploadedAvatar(dataUrl('image/png', png(1024 * 1024 + 1)))).toBeUndefined();
});
