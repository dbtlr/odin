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
const json = { lines: 8, characters: 400, room: 32, indent: 2, levels: 8 };

type Nested = Extract<Schema.Json, object>;
const isNested = (value: Schema.Json): value is Nested =>
  typeof value === 'object' && value !== null;

/**
 * JSON that keeps a list or an object on one line when it fits, and breaks one
 * level at a time. What nests past `json.levels` stays on one line: a deeper
 * indent would leave a phone's line little room, and a call for each level of
 * a value a model nested thousands deep would overflow the stack.
 */
function layOut(value: Schema.Json, indent = 0, before = 0): string {
  if (!isNested(value) || indent === json.levels * json.indent) {
    return oneLine(value);
  }
  // An empty list or object, 2 characters, never breaks.
  const flat = oneLine(value, Math.max(2, json.room - indent - before));
  if (flat !== undefined) {
    return flat;
  }
  const inner = indent + json.indent;
  const { open, close, items } = partsOf(value);
  const lines = items.map(
    ({ key, item }) => ' '.repeat(inner) + key + layOut(item, inner, key.length),
  );
  return `${open}\n${lines.join(',\n')}\n${' '.repeat(indent)}${close}`;
}

interface JsonItem {
  /** What JSON writes before the item: its name in an object, nothing in a list. */
  readonly key: string;
  readonly item: Schema.Json;
}

/** A list or an object as its brackets and what stands between them. */
function partsOf(value: Nested): {
  readonly open: string;
  readonly close: string;
  readonly items: ReadonlyArray<JsonItem>;
} {
  return Array.isArray(value)
    ? { open: '[', close: ']', items: value.map((item: Schema.Json) => ({ key: '', item })) }
    : {
        open: '{',
        close: '}',
        items: Object.entries(value).map(([name, item]) => ({
          key: `${JSON.stringify(name)}: `,
          item,
        })),
      };
}

/**
 * `value` as JSON on one line, or undefined once that is longer than `most`.
 * It keeps its own stack, because a value can nest deeper than calls can.
 */
function oneLine(value: Schema.Json): string;
function oneLine(value: Schema.Json, most: number): string | undefined;
function oneLine(value: Schema.Json, most = Infinity): string | undefined {
  const written: Array<string> = [];
  let length = 0;
  const left: Array<string | JsonItem> = [{ key: '', item: value }];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    let text: string;
    if (typeof next === 'string') {
      text = next;
    } else if (isNested(next.item)) {
      const { open, close, items } = partsOf(next.item);
      text = next.key + open;
      left.push(close);
      items.toReversed().forEach((item, at) => {
        left.push(...(at === 0 ? [item] : [', ', item]));
      });
    } else {
      text = next.key + JSON.stringify(next.item);
    }
    written.push(text);
    length += text.length;
    if (length > most) {
      return undefined;
    }
  }
  return written.join('');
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

const charactersIn = (parts: ReadonlyArray<VisiblePart>) =>
  parts.reduce((sum, part) => sum + ('code' in part ? 1 : Array.from(part.text).length), 0);

/** The first `most` characters of `parts`, a marked character counting as one. */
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
      const characters = Array.from(part.text);
      shown.push({ text: characters.slice(0, left).join('') });
      if (characters.length > left) {
        return [...shown, { text: '…' }];
      }
      left -= characters.length;
    }
  }
  return shown;
}

/** `parts` run together as one paragraph. */
const paragraph = (parts: ReadonlyArray<VisiblePart>): ReadonlyArray<VisiblePart> =>
  parts.map((part) => ('code' in part ? part : { text: part.text.replaceAll(/[ \n]+/gu, ' ') }));

/**
 * The first lines of laid-out JSON, at most `json.characters` in all. It cuts
 * lines already marked: a cut inside a joined emoji would otherwise mark a
 * joiner that the whole value does not.
 */
function openingLines(lines: ReadonlyArray<ValueLine>): ReadonlyArray<ValueLine> {
  const shown: Array<ValueLine> = [];
  let left = json.characters;
  for (const { indent, parts } of lines.slice(0, json.lines)) {
    left -= indent;
    shown.push({ indent, parts: opening(parts, Math.max(left, 0)) });
    left -= charactersIn(parts);
    if (left < 0) {
      break;
    }
    // The line break.
    left -= 1;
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
  const shown = [
    { indent: 0, parts: opening(paragraph(visibleParts(value)), long ? text.shown : text.most) },
  ];
  const size = long ? `${characters} characters` : `${lines} lines`;
  return { kind: 'text', whole, cut: { shown, label: label(size, whole, shown) } };
}

function shownJson(value: Schema.Json): ShownValue {
  const laidOut = layOut(value);
  const lines = laidOut.split('\n');
  const whole = lines.map(jsonLine);
  const characters = Array.from(laidOut).length;
  const kind = lines.length === 1 ? 'chip' : 'block';
  if (lines.length <= json.lines && characters <= json.characters) {
    return { kind, whole };
  }
  const shown = openingLines(whole);
  const size = lines.length > json.lines ? `${lines.length} lines` : `${characters} characters`;
  return { kind: 'block', whole, cut: { shown, label: label(size, whole, shown) } };
}

/** How the slip sets `value`: text as it is, and anything else, empty text included, as JSON. */
export function shownValue(value: Schema.Json): ShownValue {
  return typeof value === 'string' && value !== '' ? shownText(value) : shownJson(value);
}
