import { invisible } from './invisible.ts';

// Text a model wrote, set so the owner can see all of it (docs/thread-store.md,
// "The complete arguments"). The chat page imports this module, so it takes
// nothing from Effect or Node.

/** A run of text shown as it is, or one character shown as its code point, such as `U+202E`. */
export type VisiblePart = { readonly text: string } | { readonly code: string };

/**
 * What the text is: an argument's value, an argument's name, which stays on
 * one line, or JSON already laid out, whose spaces and line feeds are its own.
 */
export type VisibleMode = 'text' | 'name' | 'json';

// Characters no reader sees or tells from a space: controls, separators,
// surrogates without a pair, and what `invisible` names. The ordinary space
// and the line feed are decided by where they stand.
const unseen = `[[\\p{Cc}\\p{Cs}\\p{Z}]--[ \\n]]|${invisible.source}`;
// A standard emoji keeps its joiners and variation selectors.
const pattern = new RegExp(`(?<emoji>\\p{RGI_Emoji})|(?<gap>[ \\n]+)|${unseen}`, 'gv');

/**
 * Which characters of a run of spaces and line feeds show as code points: all
 * of them at either end of the text, else the spaces before a line feed, and
 * in a name the line feeds too.
 */
function unseenInGap(gap: string, atEdge: boolean, mode: VisibleMode): (at: number) => boolean {
  if (mode === 'json') {
    return () => false;
  }
  const lastFeed = gap.lastIndexOf('\n');
  return (at) => atEdge || (gap[at] === '\n' ? mode === 'name' : at < lastFeed);
}

const codePoint = (character: string) =>
  `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

/** Splits `text` into runs to show as they are and characters to show as code points. */
export function visibleParts(text: string, mode: VisibleMode = 'text'): ReadonlyArray<VisiblePart> {
  const parts: Array<VisiblePart> = [];
  let from = 0;
  const mark = (at: number, character: string) => {
    if (at > from) {
      parts.push({ text: text.slice(from, at) });
    }
    parts.push({ code: codePoint(character) });
    from = at + character.length;
  };
  for (const match of text.matchAll(pattern)) {
    const { emoji, gap } = match.groups ?? {};
    if (gap !== undefined) {
      const atEdge = match.index === 0 || match.index + gap.length === text.length;
      const isUnseen = unseenInGap(gap, atEdge, mode);
      for (let at = 0; at < gap.length; at += 1) {
        if (isUnseen(at)) {
          mark(match.index + at, gap.charAt(at));
        }
      }
    } else if (emoji === undefined) {
      mark(match.index, match[0]);
    }
  }
  if (from < text.length) {
    parts.push({ text: text.slice(from) });
  }
  return parts;
}

/** Whether `text` holds a character that shows as its code point. */
export const hasUnseen = (text: string, mode: VisibleMode = 'text'): boolean =>
  visibleParts(text, mode).some((part) => 'code' in part);
