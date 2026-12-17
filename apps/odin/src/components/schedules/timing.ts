import type { CalendarDays } from '@odin/core/schedules/rules';

// What When to run reads from what the owner types (DESIGN.md, "Editing"):
// each entry parses to the stored rule's value, or to a sentence that says
// how to write it. Nothing here touches the draft, so a bad entry keeps its
// text and the last good rule.

/** A parsed entry, or why it cannot be saved. */
export type Parsed<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: string };

/** The interval lengths Every offers, in minutes, with their labels. */
export const intervalPresets: ReadonlyArray<readonly [string, string]> = [
  ['15', '15 minutes'],
  ['30', '30 minutes'],
  ['60', '1 hour'],
  ['120', '2 hours'],
  ['180', '3 hours'],
  ['360', '6 hours'],
  ['720', '12 hours'],
  ['1440', '1 day'],
  ['10080', '1 week'],
];

/** Whether `minutes` is one of Every's lengths. */
export const isPreset = (minutes: number) =>
  intervalPresets.some(([value]) => value === String(minutes));

/** A custom interval: a whole number of minutes, 1 or more. */
export function parseMinutes(text: string): Parsed<number> {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) && Number(trimmed) >= 1
    ? { ok: true, value: Number(trimmed) }
    : { ok: false, error: 'Write a whole number of minutes, 1 or more, such as 90.' };
}

const listed = (text: string) =>
  text
    .split(',')
    .map((each) => each.trim())
    .filter((each) => each !== '');

/** Times of day, HH:MM on a 24-hour clock, separated by commas. */
export function parseTimes(text: string): Parsed<ReadonlyArray<string>> {
  const times = listed(text);
  if (times.length === 0) {
    return { ok: false, error: 'Write at least one time, such as 07:00.' };
  }
  const bad = times.find((time) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(time));
  return bad === undefined
    ? { ok: true, value: times }
    : {
        ok: false,
        error: `“${bad}” is not a time. Write times as HH:MM on a 24-hour clock, such as 07:00, 12:30.`,
      };
}

/** Days of the month, 1 to 31, separated by commas. */
export function parseMonthDays(text: string): Parsed<ReadonlyArray<number>> {
  const days = listed(text);
  if (days.length === 0) {
    return { ok: false, error: 'Write at least one day of the month, such as 1, 15.' };
  }
  const bad = days.find((day) => !/^\d+$/.test(day) || Number(day) < 1 || Number(day) > 31);
  return bad === undefined
    ? { ok: true, value: [...new Set(days.map(Number))].toSorted((a, b) => a - b) }
    : {
        ok: false,
        error: `“${bad}” is not a day of the month. Use days from 1 to 31, such as 1, 15.`,
      };
}

/** How Days shows a calendar rule's days. */
export type DaysChoice = 'daily' | 'weekdays' | 'weekends' | 'chosen' | 'month-days' | 'nth';

export const daysChoices: ReadonlyArray<readonly [DaysChoice, string]> = [
  ['daily', 'Every day'],
  ['weekdays', 'Weekdays'],
  ['weekends', 'Weekends'],
  ['chosen', 'Chosen weekdays'],
  ['month-days', 'Days of the month'],
  ['nth', 'A weekday of the month'],
];

export const weekdayNames = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** Which weekday of the month: the first to the fifth, or the last. */
export const ordinalChoices: ReadonlyArray<readonly [string, string]> = [
  ['1', 'First'],
  ['2', 'Second'],
  ['3', 'Third'],
  ['4', 'Fourth'],
  ['5', 'Fifth'],
  ['-1', 'Last'],
];

const sortedKey = (days: ReadonlyArray<number>) =>
  [...new Set(days)].toSorted((a, b) => a - b).join(',');

/** The Days choice a saved rule's days read back as, so no saved choice shows as another. */
export function daysChoiceOf(on: CalendarDays): DaysChoice {
  switch (on.kind) {
    case 'daily':
      return 'daily';
    case 'month-days':
      return 'month-days';
    case 'nth-weekday':
      return 'nth';
    case 'weekdays': {
      const key = sortedKey(on.days);
      return key === '1,2,3,4,5' ? 'weekdays' : key === '6,7' ? 'weekends' : 'chosen';
    }
  }
}

/**
 * The days a Days choice starts from, keeping what `current` already says
 * where it can: a weekday of the month starts at the first Monday.
 */
export function daysFor(choice: DaysChoice, current: CalendarDays): CalendarDays {
  switch (choice) {
    case 'daily':
      return { kind: 'daily' };
    case 'weekdays':
      return { kind: 'weekdays', days: [1, 2, 3, 4, 5] };
    case 'weekends':
      return { kind: 'weekdays', days: [6, 7] };
    case 'chosen':
      return current.kind === 'weekdays' ? current : { kind: 'weekdays', days: [1] };
    case 'month-days':
      return current.kind === 'month-days' ? current : { kind: 'month-days', days: [1] };
    case 'nth':
      return current.kind === 'nth-weekday' ? current : { kind: 'nth-weekday', n: 1, weekday: 1 };
  }
}
