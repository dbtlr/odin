import { expect, test } from 'vite-plus/test';
import {
  builtInPhrase,
  emptyPhrases,
  phraseFor,
  phraseLength,
  phraseProblem,
  phrasesSummary,
  savedPhrases,
  warnings,
} from '../src/components/settings/phrases.ts';

test('a joined emoji counts as one character toward the 30-character limit', () => {
  expect(phraseLength('👩‍👩‍👧 home')).toBe(6);
  expect(phraseProblem('x'.repeat(30))).toBeUndefined();
  expect(phraseProblem('x'.repeat(32))).toBe('32 characters. Shorten it to 30 or fewer.');
});

test('an empty thinking list uses the built-in phrase and warns, a specific waiting list uses waiting', () => {
  const phrases = { ...emptyPhrases, waiting: ['Over to you'] };
  expect(phraseFor(phrases, 'thinking', () => 0)).toBe(builtInPhrase.thinking);
  expect(phraseFor(phrases, 'waiting.secret', () => 0)).toBe('Over to you');
  expect(warnings(phrases)).toEqual(['thinking', 'replying']);
});

test('a phrase is picked at random from the usable phrases only', () => {
  const phrases = { ...emptyPhrases, replying: ['  ', 'Writing', 'Drafting'] };
  expect(phraseFor(phrases, 'replying', () => 0.99)).toBe('Drafting');
  expect(phraseFor(phrases, 'replying', () => 0)).toBe('Writing');
});

test('saving drops blank entries and trims each phrase', () => {
  expect(savedPhrases({ ...emptyPhrases, thinking: [' Mulling ', ''] }).thinking).toEqual([
    'Mulling',
  ]);
});

test('the index sums up how many phrases each state has', () => {
  expect(
    phrasesSummary({ ...emptyPhrases, thinking: ['a', 'b'], 'waiting.secret': ['c', ' '] }),
  ).toBe('3 phrases for thinking and waiting');
  expect(phrasesSummary({ ...emptyPhrases, replying: ['a'] })).toBe('1 phrase for replying');
  expect(phrasesSummary(emptyPhrases)).toBe('Built-in phrases only');
});
