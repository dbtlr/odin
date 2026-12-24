import { describe, expect, test } from 'vite-plus/test';
import { shownValue } from '../src/components/chat/argument-text.ts';

const plain = (parts: ReadonlyArray<{ text: string } | { code: string }>) =>
  parts.map((part) => ('code' in part ? `[${part.code}]` : part.text)).join('');
/** What shows at rest, a line of JSON to a row, and the control's label. */
const atRest = (value: Parameters<typeof shownValue>[0]) => {
  const { kind, cut, whole } = shownValue(value);
  return { kind, lines: (cut?.shown ?? whole).map(({ parts }) => plain(parts)), label: cut?.label };
};

describe('text', () => {
  test('short text shows whole, with its line breaks', () => {
    expect(atRest('Hi Sam,\n\nBack soon.')).toEqual({
      kind: 'text',
      lines: ['Hi Sam,\n\nBack soon.'],
      label: undefined,
    });
  });

  test('text up to 180 characters shows whole, and longer text shows its first 140', () => {
    expect(atRest('x'.repeat(180)).label).toBeUndefined();
    expect(atRest('x'.repeat(181))).toEqual({
      kind: 'text',
      lines: [`${'x'.repeat(140)}…`],
      label: 'Show all 181 characters',
    });
  });

  test('cut text runs together as one paragraph', () => {
    expect(atRest(`Hi Sam,\n\n${'x'.repeat(200)}`).lines[0]).toMatch(/^Hi Sam, x+…$/);
  });

  test('short text of many lines runs together and counts its lines', () => {
    expect(atRest('a\nb\nc\nd\ne\nf\ng')).toEqual({
      kind: 'text',
      lines: ['a b c d e f g'],
      label: 'Show all 7 lines',
    });
  });

  test('the control says when the part it hides holds a character nobody could see', () => {
    const body = `${'x'.repeat(200)}\u202egpj.exe\u200b\n`;
    expect(atRest(body).label).toBe('Show all 210 characters, 2 invisible');
    // One already on show is not hidden.
    expect(atRest(`\u202e${'x'.repeat(200)}`).label).toBe('Show all 201 characters');
  });

  test('a character outside the basic plane counts once and is never split', () => {
    expect(atRest('😀'.repeat(181))).toMatchObject({
      lines: [`${'😀'.repeat(140)}…`],
      label: 'Show all 181 characters',
    });
  });

  test('empty text shows as JSON writes it', () => {
    expect(atRest('')).toEqual({ kind: 'chip', lines: ['""'], label: undefined });
  });
});

describe('any other value', () => {
  test.each([
    [true, 'true'],
    [null, 'null'],
    [12, '12'],
    [{}, '{}'],
    [['a', 'b'], '["a", "b"]'],
    [{ email: [60], push: [] }, '{"email": [60], "push": []}'],
  ])('%j fits on one line in a chip', (value, line) => {
    expect(atRest(value)).toEqual({ kind: 'chip', lines: [line], label: undefined });
  });

  test('a longer one breaks one level at a time, and marks what JSON leaves unseen', () => {
    const shown = shownValue({
      track_opens: false,
      attachments: ['restart-plan\u202efdp.sh', 'a\tb'],
    });
    expect(shown.kind).toBe('block');
    expect(shown.whole.map(({ indent, parts }) => ' '.repeat(indent) + plain(parts))).toEqual([
      '{',
      '  "track_opens": false,',
      '  "attachments": [',
      '    "restart-plan[U+202E]fdp.sh",',
      String.raw`    "a\tb"`,
      '  ]',
      '}',
    ]);
  });

  test('an empty list under a long name stays on its line', () => {
    const name = 'recipients_of_the_blind_copy_of_this_message';
    expect(atRest({ [name]: [] }).lines).toEqual(['{', `"${name}": []`, '}']);
  });

  test('JSON over 8 lines shows its first 8 and counts them all', () => {
    const { lines, label } = atRest(Array.from({ length: 20 }, (_, index) => `address ${index}`));
    expect(lines).toHaveLength(8);
    expect(label).toBe('Show all 22 lines');
  });

  test('few lines of very long JSON are cut by characters', () => {
    const { lines, label } = atRest({ body: 'x'.repeat(5000), after: '\u200b' });
    expect(lines.join('').length).toBeLessThanOrEqual(401);
    expect(label).toMatch(/^Show all 5\d{3} characters, 1 invisible$/);
  });

  test.each([
    ['list', '[', ']'],
    ['object', '{"a": ', '}'],
  ])('a %s nested past 8 levels keeps the rest on one line, whole', (_kind, open, close) => {
    // Far deeper than JSON.stringify can write, or a call for each level can go.
    const deep = 100_000;
    const value = JSON.parse(`${open.repeat(deep)}1${close.repeat(deep)}`);
    const { whole, cut } = shownValue(value);
    expect(whole.map(({ indent }) => indent / 2)).toEqual([
      ...Array.from({ length: 9 }, (_, level) => level),
      ...Array.from({ length: 8 }, (_, level) => 7 - level),
    ]);
    expect(cut?.label).toBe('Show all 17 lines');
    const written = whole.map(({ parts }) => plain(parts)).join('');
    // Compared here, because a failed match would print both texts.
    expect(written === `${open.repeat(deep)}1${close.repeat(deep)}`).toBe(true);
  });

  // The cut falls inside the emoji, just before it, and just after its first half.
  test.each([392, 393, 394])(
    'a cut near a joined emoji after %i characters still counts what it hides',
    (before) => {
      const { lines, label } = atRest([
        `${'a'.repeat(before)}👩‍🚒${'a'.repeat(30)}\u202e${'a'.repeat(10)}`,
      ]);
      expect(label).toBe(`Show all ${before + 52} characters, 1 invisible`);
      expect(lines.join('')).not.toContain('[U+');
    },
  );
});
