import type { CalendarDays, ScheduleRule } from './rules.ts';

// A Schedule's rule in words, for the owner's UI and the Agent's Approvals
// alike, so a rule reads the same wherever it shows. Pure and free of the
// store, so the chat page can import it.

const weekdayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ordinals = ['first', 'second', 'third', 'fourth', 'fifth'];

/** Joins words as a sentence does: "a", "a and b", "a, b and c". */
function listed(words: ReadonlyArray<string>): string {
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
}

function ordinal(day: number): string {
  const tens = day % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][day % 10] ?? 'th');
  return `${day}${suffix}`;
}

function countOf(count: number, unit: string): string {
  return count === 1 ? `every ${unit}` : `every ${count} ${unit}s`;
}

function daysOf(on: CalendarDays): string {
  switch (on.kind) {
    case 'daily':
      return 'every day';
    case 'weekdays': {
      const days = [...new Set(on.days)].toSorted((a, b) => a - b);
      if (days.join() === '1,2,3,4,5') {
        return 'weekdays';
      }
      if (days.join() === '6,7') {
        return 'weekends';
      }
      if (days.length === 7) {
        return 'every day';
      }
      return listed(days.map((day) => `${weekdayNames[day - 1] ?? ''}s`));
    }
    case 'month-days':
      return `the ${listed(on.days.map(ordinal))} of each month`;
    case 'nth-weekday':
      return `the ${on.n === -1 ? 'last' : (ordinals[on.n - 1] ?? `${on.n}th`)} ${weekdayNames[on.weekday - 1] ?? ''} of each month`;
  }
}

/**
 * The rule in words, starting in lower case unless it starts with a day's
 * name: "every hour", "weekdays at 12:30", "Fridays at 16:00". With `zone`,
 * a calendar or cron rule names its time zone.
 */
export function describeRule(
  rule: ScheduleRule,
  { zone = false }: { readonly zone?: boolean } = {},
): string {
  switch (rule.kind) {
    case 'interval': {
      const { minutes } = rule;
      if (minutes % 1440 === 0) {
        return countOf(minutes / 1440, 'day');
      }
      if (minutes % 60 === 0) {
        return countOf(minutes / 60, 'hour');
      }
      return countOf(minutes, 'minute');
    }
    case 'calendar':
      return `${daysOf(rule.on)} at ${listed(rule.at)}${zone ? ` in ${rule.timeZone}` : ''}`;
    case 'cron':
      return `cron “${rule.expression}”${zone ? ` in ${rule.timeZone}` : ''}`;
  }
}

/** `text` with its first letter in upper case, as a label or a sentence starts. */
export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
