import { describe, expect, test } from 'vite-plus/test';
import { visibleParts } from '../src/visible-text.ts';
import type { VisibleMode } from '../src/visible-text.ts';

/** The parts as one line: each marked character as its code point in brackets. */
const shown = (text: string, mode: VisibleMode = 'text') =>
  visibleParts(text, mode)
    .map((part) => ('code' in part ? `[${part.code}]` : part.text))
    .join('');

describe('the characters an owner could not see show as code points', () => {
  test.each([
    ['restart-plan\u202efdp.sh', 'restart-plan[U+202E]fdp.sh'],
    ['to\u200b', 'to[U+200B]'],
    ['soft\u00adhyphen', 'soft[U+00AD]hyphen'],
    ['blank\u2800', 'blank[U+2800]'],
    ['nul\u0000 tab\t', 'nul[U+0000] tab[U+0009]'],
    ['no\u00a0break', 'no[U+00A0]break'],
    ['one\ud800', 'one[U+D800]'],
    ['tag\u{e0041}', 'tag[U+E0041]'],
  ])('%j', (text, expected) => {
    expect(shown(text)).toBe(expected);
  });
});

test('ordinary text in any script is left alone', () => {
  const text = 'Hi Sam,\n\nI’ll restart it at 09:00. שלום، 你好  twice';
  expect(shown(text)).toBe(text);
});

test('only a line feed breaks a line: every other line end is marked', () => {
  expect(shown('a\nb')).toBe('a\nb');
  expect(shown('a\r\nb')).toBe('a[U+000D]\nb');
  expect(shown('a\u0085b\u2028c\u2029d')).toBe('a[U+0085]b[U+2028]c[U+2029]d');
});

test('a space or a line feed nobody could see at an edge or a line’s end is marked', () => {
  expect(shown('  a b \n')).toBe('[U+0020][U+0020]a b[U+0020][U+000A]');
  expect(shown('hello \nworld')).toBe('hello[U+0020]\nworld');
  expect(shown(' ')).toBe('[U+0020]');
});

test('the joiners and variation selectors of a standard emoji are part of it', () => {
  const family = '👨\u200d👩\u200d👧';
  expect(shown(`${family} ❤\ufe0f`)).toBe(`${family} ❤\ufe0f`);
  expect(shown('a\u200db')).toBe('a[U+200D]b');
  expect(shown('👧\u200d')).toBe('👧[U+200D]');
});

test('a name marks its line feeds, and JSON leaves its own layout alone', () => {
  expect(shown('to\nfrom', 'name')).toBe('to[U+000A]from');
  expect(shown('{\n  "a": " \u202e "\n}', 'json')).toBe('{\n  "a": " [U+202E] "\n}');
});

test('a very long run of spaces is read in one pass', () => {
  const started = performance.now();
  expect(visibleParts(`a${' '.repeat(200_000)}b`)).toHaveLength(1);
  expect(visibleParts(`a${' '.repeat(200_000)}\nb`)).toHaveLength(200_002);
  expect(performance.now() - started).toBeLessThan(2000);
});
