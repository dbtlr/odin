import { visibleParts } from '@odin/core/visible-text';
import type { VisiblePart } from '@odin/core/visible-text';
import type { Schema } from 'effect';

// How an Approval slip sets one argument's value, and where it cuts a long one
// (DESIGN.md, "Complete arguments"). Cutting by characters and lines, not by
// what fits, lets the control say exactly what it hides.

/** One line of a value. Only JSON indents; text is a single entry with its own line breaks. */
export interface ValueLine {
  readonly indent: number;
  readonly parts: ReadonlyArray<VisiblePart>;
}

export interface ShownValue {
  readonly kind: 'text' | 'chip' | 'block';
  readonly whole: ReadonlyArray<ValueLine>;
  /** What shows at rest and what the control says, for a value too long to show whole. */
  readonly cut?: { readonly shown: ReadonlyArray<ValueLine>; readonly label: string };
}

const text = { most: 180, shown: 140, lines: 6 };
const json = { lines: 8, characters: 400, room: 32, indent: 2 };

/** JSON that keeps a list or an object on one line when it fits, and breaks one level at a time. */
function layOut(value: Schema.Json, indent = 0, before = 0): string {
  const flat = oneLine(value);
  if (
    typeof value !== 'object' ||
    value === null ||
    flat === '[]' ||
    flat === '{}' ||
    indent + before + flat.length <= json.room
  ) {
    return flat;
  }
  const inner = indent + json.indent;
  const pad = ' '.repeat(inner);
  const [open, close, items] = Array.isArray(value)
    ? ['[', ']', value.map((item: Schema.Json) => layOut(item, inner))]
    : [
        '{',
        '}',
        Object.entries(value).map(([name, item]) => {
          const key = `${JSON.stringify(name)}: `;
          return key + layOut(item, inner, key.length);
        }),
      ];
  return `${open}\n${items.map((item) => pad + item).join(',\n')}\n${' '.repeat(indent)}${close}`;
}

function oneLine(value: Schema.Json): string {
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value);
  }
  return Array.isArray(value)
    ? `[${value.map(oneLine).join(', ')}]`
    : `{${Object.entries(value)
        .map(([name, item]) => `${JSON.stringify(name)}: ${oneLine(item)}`)
        .join(', ')}}`;
}

const jsonLine = (line: string): ValueLine => {
  const written = line.trimStart();
  return { indent: line.length - written.length, parts: visibleParts(written, 'json') };
};

const spacing = new Set(['U+0020', 'U+000A', 'U+000D']);
/** How many characters nobody could see `lines` marks, white space at an end aside. */
const unseenIn = (lines: ReadonlyArray<ValueLine>) =>
  lines.flatMap(({ parts }) => parts).filter((part) => 'code' in part && !spacing.has(part.code))
    .length;

/** The control of a cut value: its whole size, and what nobody could see in the part it hides. */
function label(
  size: string,
  whole: ReadonlyArray<ValueLine>,
  shown: ReadonlyArray<ValueLine>,
): string {
  const hidden = unseenIn(whole) - unseenIn(shown);
  return `Show all ${size}${hidden > 0 ? `, ${hidden} invisible` : ''}`;
}

/** The first `most` characters of `parts` as one paragraph, a marked character counting as one. */
function opening(parts: ReadonlyArray<VisiblePart>, most: number): ReadonlyArray<VisiblePart> {
  const shown: Array<VisiblePart> = [];
  let left = most;
  for (const part of parts) {
    if (left === 0) {
      return [...shown, { text: '…' }];
    }
    if ('code' in part) {
      shown.push(part);
      left -= 1;
    } else {
      const characters = Array.from(part.text.replaceAll(/[ \n]+/gu, ' '));
      shown.push({ text: characters.slice(0, left).join('') });
      if (characters.length > left) {
        return [...shown, { text: '…' }];
      }
      left -= characters.length;
    }
  }
  return shown;
}

function shownText(value: string): ShownValue {
  const whole = [{ indent: 0, parts: visibleParts(value) }];
  const characters = Array.from(value).length;
  const lines = value.split('\n').length;
  if (characters <= text.most && lines <= text.lines) {
    return { kind: 'text', whole };
  }
  const long = characters > text.most;
  const shown = [{ indent: 0, parts: opening(visibleParts(value), long ? text.shown : text.most) }];
  const size = long ? `${characters} characters` : `${lines} lines`;
  return { kind: 'text', whole, cut: { shown, label: label(size, whole, shown) } };
}

function shownJson(value: Schema.Json): ShownValue {
  const laidOut = layOut(value);
  const lines = laidOut.split('\n');
  const whole = lines.map(jsonLine);
  const characters = Array.from(laidOut);
  const kind = lines.length === 1 ? 'chip' : 'block';
  if (lines.length <= json.lines && characters.length <= json.characters) {
    return { kind, whole };
  }
  const first = Array.from(lines.slice(0, json.lines).join('\n'));
  const shown = first.slice(0, json.characters).join('').split('\n').map(jsonLine);
  const last = shown.at(-1);
  if (first.length > json.characters && last !== undefined) {
    shown[shown.length - 1] = { ...last, parts: [...last.parts, { text: '…' }] };
  }
  const size =
    lines.length > json.lines ? `${lines.length} lines` : `${characters.length} characters`;
  return { kind: 'block', whole, cut: { shown, label: label(size, whole, shown) } };
}

/** How the slip sets `value`: text as it is, and anything else, empty text included, as JSON. */
export function shownValue(value: Schema.Json): ShownValue {
  return typeof value === 'string' && value !== '' ? shownText(value) : shownJson(value);
}
