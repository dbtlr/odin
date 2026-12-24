import { expect, test } from 'vite-plus/test';
import { invisible } from '../src/invisible.ts';
import { topicNameKey } from '../src/thread-store/topic-name.ts';

test('names that differ only by invisible characters, case or width compare as one', () => {
  for (const name of [
    'FLEET',
    'Fle\u200bet',
    '\u2060Fleet\u00ad',
    'Fleet \u200b',
    'Fleet\ufe0f',
    'Fleet\u3164',
    'Ｆｌｅｅｔ',
  ]) {
    expect(topicNameKey(name)).toBe('fleet');
  }
  expect(topicNameKey('Ａｌｌ\u3000Ｔｈｒｅａｄｓ')).toBe('all threads');
  // An invisible character cannot keep a letter from its accent.
  expect(topicNameKey('Cafe\u200b\u0301')).toBe(topicNameKey('Café'));
});

test('a final sigma compares as any other, so names that differ by case alone are one', () => {
  for (const [one, other] of [
    ['ΟΣ', 'οσ'],
    ['ος\u2800α', 'ΟΣ\u2800Α'],
  ] as const) {
    expect(topicNameKey(one)).toBe(topicNameKey(other));
  }
});

test('names in different words or scripts stay apart', () => {
  const names = ['Fleet', 'Flotte', 'Флот', '艦隊', 'أسطول', 'बेड़ा', 'Fleet 🚢'];
  expect(new Set(names.map(topicNameKey)).size).toBe(names.length);
});

test('names that visibly differ by more than case or width stay apart', () => {
  for (const [one, other] of [
    ['Area m²', 'Area m2'],
    ['Plan ①', 'Plan 1'],
    ['Odin™', 'OdinTM'],
    ['㍿', '株式会社'],
  ] as const) {
    expect(topicNameKey(one)).not.toBe(topicNameKey(other));
  }
});

test('a run of white space compares as one space', () => {
  for (const name of [
    'All  Threads',
    'All \u200b Threads',
    'All \u00a0Threads',
    ' All\u3000 Threads ',
  ]) {
    expect(topicNameKey(name)).toBe('all threads');
  }
});

test('an invisible character does not change how a capital sigma compares', () => {
  for (const hidden of ['\u200b', '\u2800', '\u3164', '\u115f', '\ufff0']) {
    expect(topicNameKey(`ΟΔΟΣ${hidden}Α`)).toBe(topicNameKey('ΟΔΟΣΑ'));
    expect(topicNameKey(`ΟΔΟ${hidden}Σ`)).toBe(topicNameKey('ΟΔΟΣ'));
  }
});

const flag = (region: string) =>
  `🏴${Array.from(`${region}\u007f`, (c) => String.fromCodePoint(0xe_00_00 + c.charCodeAt(0))).join('')}`;
const england = flag('gbeng');
const family = '👨\u200d👩\u200d👧';
const burningHeart = '❤\ufe0f\u200d🔥';
const lifter = '🏋\ufe0f\u200d♂\ufe0f';
const technician = '👩🏽\u200d💻';

test('a standard emoji sequence keeps the joiners and tags that change what it draws', () => {
  for (const [one, other] of [
    [england, flag('gbsct')],
    [england, '🏴'],
    [family, '👨👩👧'],
    [burningHeart, '❤\ufe0f🔥'],
    [lifter, '🏋\ufe0f♂\ufe0f'],
    [technician, '👩🏽💻'],
  ] as const) {
    expect(topicNameKey(one)).not.toBe(topicNameKey(other));
  }
});

test('an emoji compares without its variation selectors, joined or not', () => {
  for (const name of ['❤\ufe0f', burningHeart, lifter, '👁\ufe0f\u200d🗨\ufe0f', '1\ufe0f\u20e3']) {
    expect(topicNameKey(name)).toBe(topicNameKey(name.replaceAll('\ufe0f', '')));
    expect(topicNameKey(name)).not.toContain('\ufe0f');
  }
});

test('a joiner or a tag outside a standard emoji sequence is removed', () => {
  expect(topicNameKey('🚢\u200d🚢')).toBe('🚢🚢');
  expect(topicNameKey(`${family}\u200d`)).toBe(topicNameKey(family));
  expect(topicNameKey('Fleet\u{e0067}')).toBe('fleet');
  expect(topicNameKey('🚢\u{e0067}\u{e007f}')).toBe('🚢');
  expect(topicNameKey('می\u200cخواهم')).toBe('میخواهم');
});

test('an invisible character put anywhere in an emoji name leaves a key that is its own key', () => {
  const hidden: Array<string> = [];
  for (let code = 0; code <= 0x10_ff_ff; code += 1) {
    const character = String.fromCodePoint(code);
    if (character.replaceAll(invisible, '') === '') {
      hidden.push(character);
    }
  }
  const wrong = new Set<string>();
  for (const name of [`${england} A`, `${family} A`, burningHeart, lifter, technician]) {
    const key = topicNameKey(name);
    const characters = Array.from(name);
    for (let at = 0; at <= characters.length; at += 1) {
      for (const character of hidden) {
        const changed = topicNameKey(characters.toSpliced(at, 0, character).join(''));
        // A joiner or a tag can break a sequence, which then draws differently.
        const breaks = /[\u200d\u{e0020}-\u{e007f}]/u.test(character);
        if (topicNameKey(changed) !== changed || (!breaks && changed !== key)) {
          wrong.add(`${name} ${at} ${character.codePointAt(0)?.toString(16)}`);
        }
      }
    }
  }
  expect([...wrong]).toEqual([]);
});

test('a key is its own key, for every code point alone and beside others', () => {
  const unstable: Array<number> = [];
  for (let code = 0; code <= 0x10_ff_ff; code += 1) {
    const character = String.fromCodePoint(code);
    for (const name of [character, `I${character}\u0307`, `e${character}\u0301`]) {
      const key = topicNameKey(name);
      if (topicNameKey(key) !== key) {
        unstable.push(code);
      }
    }
  }
  expect(unstable).toEqual([]);
});
