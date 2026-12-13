// Status phrases: docs/configuration.md, "Status phrases".

export const phraseKeys = [
  'thinking',
  'replying',
  'waiting.approval',
  'waiting.question',
  'waiting.secret',
  'waiting',
] as const;
export type PhraseKey = (typeof phraseKeys)[number];
export type Phrases = { readonly [key in PhraseKey]: ReadonlyArray<string> };

export const emptyPhrases: Phrases = {
  thinking: [],
  replying: [],
  waiting: [],
  'waiting.approval': [],
  'waiting.question': [],
  'waiting.secret': [],
};

export const phraseLabels = {
  thinking: 'Thinking',
  replying: 'Replying',
  'waiting.approval': 'Waiting for approval',
  'waiting.question': 'Waiting for an answer',
  'waiting.secret': 'Waiting for a secret',
  waiting: 'Waiting, in general',
} as const satisfies Record<PhraseKey, string>;

export const builtInPhrase = {
  thinking: 'Thinking…',
  replying: 'Replying…',
  waiting: 'Waiting for you',
} as const;

export const phraseLimit = 30;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function phraseLength(phrase: string) {
  return [...graphemes.segment(phrase.trim())].length;
}
export function phraseProblem(phrase: string) {
  const length = phraseLength(phrase);
  return length > phraseLimit
    ? `${length} characters. Shorten it to ${phraseLimit} or fewer.`
    : undefined;
}

const usable = (list: ReadonlyArray<string>) =>
  list.flatMap((phrase) => (phrase.trim() === '' ? [] : [phrase.trim()]));

type BuiltIn = keyof typeof builtInPhrase;
const general = (key: PhraseKey): BuiltIn =>
  key === 'thinking' || key === 'replying' ? key : 'waiting';

/** One phrase for a state, from its list, then the general waiting list, then the built-in. */
export function phraseFor(phrases: Phrases, key: PhraseKey, random: () => number = Math.random) {
  const own = usable(phrases[key]);
  const list = own.length > 0 ? own : usable(phrases[general(key)]);
  return list.length > 0
    ? (list[Math.min(list.length - 1, Math.floor(random() * list.length))] ?? '')
    : builtInPhrase[general(key)];
}

/** The lists that fall back to a built-in phrase, which settings warns about. */
export function warnings(phrases: Phrases): ReadonlyArray<BuiltIn> {
  return (['thinking', 'replying', 'waiting'] as const).filter(
    (key) => usable(phrases[key]).length === 0,
  );
}

export function savedPhrases(
  phrases: Partial<Phrases>,
  onLong?: (key: PhraseKey) => void,
): Phrases {
  return mapPhrases((key) =>
    usable(phrases[key] ?? []).filter((text) => {
      if (!phraseProblem(text)) {
        return true;
      }
      onLong?.(key);
      return false;
    }),
  );
}

function mapPhrases(each: (key: PhraseKey) => ReadonlyArray<string>): Phrases {
  return {
    thinking: each('thinking'),
    replying: each('replying'),
    waiting: each('waiting'),
    'waiting.approval': each('waiting.approval'),
    'waiting.question': each('waiting.question'),
    'waiting.secret': each('waiting.secret'),
  };
}

export function phrasesSummary(phrases: Phrases) {
  const states = (['thinking', 'replying', 'waiting'] as const).filter((state) =>
    phraseKeys.some((key) => general(key) === state && usable(phrases[key]).length > 0),
  );
  const count = phraseKeys.reduce((total, key) => total + usable(phrases[key]).length, 0);
  if (count === 0) {
    return 'Built-in phrases only';
  }
  const names =
    states.length > 1 ? `${states.slice(0, -1).join(', ')} and ${states.at(-1)}` : states[0];
  return `${count} ${count === 1 ? 'phrase' : 'phrases'} for ${names}`;
}
