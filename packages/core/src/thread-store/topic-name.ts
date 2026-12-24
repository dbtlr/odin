import { Option } from 'effect';
import { invisible } from '../invisible.ts';

/** The name that stands for no Topic. Topic names cannot be it. */
export const unfiledTopic = 'Unfiled';

const widthForms = /[\u3000\uff00-\uffef]+/gu;
// What a standard emoji sequence is built with: the joiner, and the tags of a
// flag such as England's. Sequences that differ there draw differently.
const joiner = String.raw`\u200d`;
const tags = String.raw`\u{e0020}-\u{e007f}`;
const alwaysHidden = new RegExp(`[${invisible.source}--[${joiner}${tags}]]`, 'gv');
// The lookahead spares every other character the slow match of a whole sequence.
const emoji = String.raw`(?=\p{Emoji})(\p{RGI_Emoji})`;
const emojiOrTag = new RegExp(`${emoji}|[${tags}]`, 'gv');
const emojiOrJoiner = new RegExp(`${emoji}|${joiner}`, 'gv');
/** A character that a standard emoji sequence writes with the variation selector U+FE0F. */
const drawnAsText = /[\p{Extended_Pictographic}--\p{Emoji_Presentation}](?!\p{Emoji_Modifier})/gv;

/**
 * The name without its invisible characters, except the joiners and tags of a
 * standard emoji sequence. Such a sequence is recognized however its variation
 * selectors and other invisible characters were written.
 */
const withoutInvisible = (name: string) =>
  name
    .replaceAll(alwaysHidden, '')
    .replaceAll(emojiOrTag, '$1')
    .replaceAll(drawnAsText, '$&\ufe0f')
    .replaceAll(emojiOrJoiner, '$1')
    .replaceAll('\ufe0f', '');

/**
 * What a Topic name is compared by: the name without case, character width,
 * repeated white space, or invisible characters other than the joiners and
 * tags of a standard emoji sequence. Every other visible difference counts.
 * For comparison only; a name is kept as written.
 */
export function topicNameKey(name: string): string {
  // Invisible characters go before case is lowered, because a capital sigma
  // is lowered by its neighbors. Lowering can leave a sequence that NFC
  // composes, so it runs again.
  return (
    withoutInvisible(name.replaceAll(widthForms, (form) => form.normalize('NFKC')))
      .normalize('NFC')
      .toLowerCase()
      // Lowercasing writes a sigma that ends a word as another letter.
      .replaceAll('ς', 'σ')
      .normalize('NFC')
      .replaceAll(/\s+/gu, ' ')
      .trim()
  );
}

/**
 * The Topic that `name` names, with a null id for Unfiled: the one whose name
 * differs at most by case, else the only one with the same key. None when no
 * name matches, or when several stored lookalikes do.
 */
export function topicNamed(
  name: string,
  topics: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): Option.Option<{ readonly id: string | null; readonly name: string }> {
  const named = [{ id: null, name: unfiledTopic }, ...topics];
  const wanted = name.trim().toLowerCase();
  const exact = named.find((topic) => topic.name.toLowerCase() === wanted);
  if (exact !== undefined) {
    return Option.some(exact);
  }
  const key = topicNameKey(name);
  const [only, ...others] = named.filter((topic) => topicNameKey(topic.name) === key);
  return only === undefined || others.length > 0 ? Option.none() : Option.some(only);
}
