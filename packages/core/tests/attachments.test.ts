import { expect, test } from 'vite-plus/test';
import {
  attachmentName,
  attachmentUrl,
  classifyAttachment,
  formatSize,
  imageContentType,
  isContentId,
  maxAttachments,
  maxImageBytes,
  maxTextBytes,
  textContentType,
  tooManyAttachments,
} from '../src/attachments.ts';

const bytesOf = (...values: ReadonlyArray<number>) => new Uint8Array(values);
const ascii = (text: string) => new TextEncoder().encode(text);
/** `prefix` followed by zero bytes, `length` bytes in all. */
function padded(prefix: Uint8Array, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set(prefix);
  return bytes;
}

const png = bytesOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const jpeg = bytesOf(0xff, 0xd8, 0xff, 0xe0, 0, 16);
const webp = new Uint8Array([...ascii('RIFF'), 36, 0, 0, 0, ...ascii('WEBPVP8 ')]);
const gif87 = ascii('GIF87a\u0001\u0000');
const gif89 = ascii('GIF89a\u0001\u0000');

test('the limits are the contract numbers', () => {
  expect(maxAttachments).toBe(4);
  expect(maxImageBytes).toBe(5_242_880);
  expect(maxTextBytes).toBe(204_800);
  expect(textContentType).toBe('text/plain; charset=utf-8');
  expect(tooManyAttachments).toBe('A message can carry 4 attachments.');
});

test.each([
  ['PNG', png, 'image/png'],
  ['JPEG', jpeg, 'image/jpeg'],
  ['WebP', webp, 'image/webp'],
  ['GIF87a', gif87, 'image/gif'],
  ['GIF89a', gif89, 'image/gif'],
] as const)('the leading bytes of a %s file name its image type', (_kind, bytes, type) => {
  expect(imageContentType(bytes)).toBe(type);
});

test.each([
  ['an empty file', bytesOf()],
  ['text', ascii('Hello there')],
  ['a truncated PNG signature', png.slice(0, 7)],
  [
    'a RIFF file that is not WebP',
    new Uint8Array([...ascii('RIFF'), 36, 0, 0, 0, ...ascii('WAVE')]),
  ],
  ['a GIF with an unknown version', ascii('GIF88a')],
  ['a PDF', ascii('%PDF-1.7')],
])('%s is no image', (_kind, bytes) => {
  expect(imageContentType(bytes)).toBeUndefined();
});

test('a name loses its directory, with either slash', () => {
  expect(attachmentName('photo.png')).toBe('photo.png');
  expect(attachmentName('/home/drew/logs/cliproxy.log')).toBe('cliproxy.log');
  expect(attachmentName(String.raw`C:\Users\drew\notes.txt`)).toBe('notes.txt');
});

test('a name is 1 to 255 code points with no control character', () => {
  expect(attachmentName('')).toBeUndefined();
  expect(attachmentName('logs/')).toBeUndefined();
  expect(attachmentName('a'.repeat(255))).toBe('a'.repeat(255));
  expect(attachmentName('a'.repeat(256))).toBeUndefined();
  // 255 astral code points are 510 UTF-16 units and still fit.
  expect(attachmentName('😀'.repeat(255))).toBe('😀'.repeat(255));
  expect(attachmentName('bad\nname.txt')).toBeUndefined();
  expect(attachmentName('bad\u0000name.txt')).toBeUndefined();
  expect(attachmentName('bad\u007fname.txt')).toBeUndefined();
  expect(attachmentName('Résumé 2026.md')).toBe('Résumé 2026.md');
});

test('bytes that begin as an image are an image, whatever the name says', () => {
  expect(classifyAttachment('notes.txt', png, 'Odin')).toEqual({
    ok: true,
    name: 'notes.txt',
    contentType: 'image/png',
    kind: 'image',
  });
});

test('an image may be exactly 5 MB, and one byte more is refused', () => {
  expect(classifyAttachment('big.png', padded(png, maxImageBytes), 'Odin')).toMatchObject({
    ok: true,
    kind: 'image',
  });
  expect(classifyAttachment('clip.png', padded(png, 48 * 1024 * 1024), 'Odin')).toEqual({
    ok: false,
    reason: 'clip.png is 48 MB. Images can be up to 5 MB.',
  });
  expect(classifyAttachment('big.png', padded(png, maxImageBytes + 1), 'Odin')).toEqual({
    ok: false,
    reason: 'big.png is 5.0 MB. Images can be up to 5 MB.',
  });
});

test('UTF-8 text is a text file, stored as plain text', () => {
  expect(classifyAttachment('cliproxy.log', ascii('line one\nlínea dos\n'), 'Odin')).toEqual({
    ok: true,
    name: 'cliproxy.log',
    contentType: 'text/plain; charset=utf-8',
    kind: 'text',
  });
});

test('a text file may be exactly 200 KB, and one byte more is refused', () => {
  expect(classifyAttachment('a.log', ascii('a'.repeat(maxTextBytes)), 'Odin')).toMatchObject({
    ok: true,
    kind: 'text',
  });
  expect(classifyAttachment('a.log', ascii('a'.repeat(maxTextBytes + 1)), 'Odin')).toEqual({
    ok: false,
    reason: 'a.log is 200 KB. Text files can be up to 200 KB.',
  });
});

const mustBeText = (file: string) => ({
  ok: false,
  reason: `${file} can't be attached. Text files must be UTF-8 text.`,
});

test('a text-named file with a NUL or invalid UTF-8 must be UTF-8 text', () => {
  expect(classifyAttachment('dump.txt', ascii('a\u0000b'), 'Odin')).toEqual(mustBeText('dump.txt'));
  expect(classifyAttachment('latin1.CSV', bytesOf(0x63, 0x61, 0x66, 0xe9), 'Odin')).toEqual(
    mustBeText('latin1.CSV'),
  );
});

test('a file that is neither an image nor UTF-8 text names what the Agent takes', () => {
  const pdf = new Uint8Array([...ascii('%PDF-1.7\n'), 0xe2, 0xe3, 0xcf, 0xd3, 0]);
  expect(classifyAttachment('report.pdf', pdf, 'Odin')).toEqual({
    ok: false,
    reason: "report.pdf can't be attached. Odin takes images and text files.",
  });
  // A text extension does not help a file over the text limit.
  const big = padded(bytesOf(0xff), maxTextBytes + 1);
  expect(classifyAttachment('huge.txt', big, 'Mira')).toEqual({
    ok: false,
    reason: "huge.txt can't be attached. Mira takes images and text files.",
  });
});

test('a name that breaks the name rule is refused before its bytes are read', () => {
  expect(classifyAttachment('bad\nname.png', png, 'Odin')).toEqual({
    ok: false,
    reason: "A file's name can't be used. Rename it and attach it again.",
  });
});

test('the refusal names the file without its directory', () => {
  expect(classifyAttachment('/tmp/report.pdf', bytesOf(0, 1, 2), 'Odin')).toEqual({
    ok: false,
    reason: "report.pdf can't be attached. Odin takes images and text files.",
  });
});

test.each([
  [0, '0 bytes'],
  [1, '1 byte'],
  [412, '412 bytes'],
  [1023, '1023 bytes'],
  [1024, '1.0 KB'],
  [1229, '1.2 KB'],
  [38 * 1024 + 300, '38 KB'],
  [1_258_291, '1.2 MB'],
  [1024 * 1024 - 1, '1.0 MB'],
  [48 * 1024 * 1024, '48 MB'],
])('%i bytes read as %s', (bytes, shown) => {
  expect(formatSize(bytes)).toBe(shown);
});

test('a content id is 64 lowercase hex characters, read at its route', () => {
  const id = 'ab'.repeat(32);
  expect(isContentId(id)).toBe(true);
  expect(isContentId(id.toUpperCase())).toBe(false);
  expect(isContentId(id.slice(1))).toBe(false);
  expect(isContentId(`${id}0`)).toBe(false);
  expect(isContentId('g'.repeat(64))).toBe(false);
  expect(attachmentUrl(id)).toBe(`/api/attachments/${id}`);
});
