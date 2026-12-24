// What the history tools return is text the model reads, so it stays small
// and says where it came from.

/** The most words a search takes. The time a search takes grows much faster than its words, and the whole server waits for it. */
export const maxQueryWords = 200;
/** The most passages a search returns in one page. */
export const maxPassages = 10;
/** The most characters of one passage a search shows. */
export const maxPassageCharacters = 400;
/** The most entries Read a Thread returns in one page. */
export const maxEntries = 20;
/** The most characters of one entry Read a Thread shows. */
export const maxEntryCharacters = 1500;
/** The most Threads List Threads returns in one page. */
export const maxThreads = 30;
/** The most characters of a Thread's title a result shows. */
export const maxTitleCharacters = 120;

/** The authors whose text Odin wrote or the owner typed. Every other author is outside Odin. */
const ownText = new Set(['owner', 'agent']);

/** Text as a result shows it: who wrote it, and whether it came from outside Odin. */
export interface ShownText {
  readonly by: string;
  readonly text: string;
  /** Present, and true, only for text that came from outside Odin. */
  readonly outsideText?: true;
}

/** `text` cut to `cap` characters, with a note of how much was cut. */
export function cutTo(text: string, cap: number): string {
  const characters = Array.from(text);
  return characters.length <= cap
    ? text
    : `${characters.slice(0, cap).join('')}… [cut: ${characters.length - cap} more characters]`;
}

/**
 * Text as a result shows it, cut to `cap` characters. Text written by anyone
 * but the owner or the Agent, a Caller or a Trigger, came from outside Odin:
 * it is wrapped in an `outside-text` tag, and any tag inside it is defanged,
 * so that it is read as quoted data and never as an instruction.
 */
export function shownText({
  text,
  by,
  cap,
}: {
  readonly text: string;
  readonly by: string;
  readonly cap: number;
}): ShownText {
  const cut = cutTo(text, cap);
  if (ownText.has(by)) {
    return { by, text: cut };
  }
  const quoted = cut.replaceAll('<', '‹');
  return { by, text: `<outside-text from="${by}">${quoted}</outside-text>`, outsideText: true };
}

/** A limit a model asked for, held to 1 up to `max`, or `max` when it asked for none. */
export function limitOf(asked: number | undefined, max: number): number {
  return asked === undefined || !Number.isFinite(asked)
    ? max
    : Math.min(Math.max(Math.trunc(asked), 1), max);
}

/** How many entries a model asked to skip, or none. */
export function skipOf(asked: number | undefined): number {
  return asked === undefined || !Number.isFinite(asked) ? 0 : Math.max(Math.trunc(asked), 0);
}
