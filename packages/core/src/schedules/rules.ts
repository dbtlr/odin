import { Schema } from 'effect';

// When a Schedule fires (ADR-0012). A fixed interval measures elapsed time.
// A calendar rule and a five-field cron expression name local times in a time
// zone: a local time the clock skips never fires and leaves no debt, and a
// local time the clock repeats fires only at its first occurrence. Everything
// here is pure: a time is milliseconds since the epoch, and no clock is read.

const Weekday = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7 }));

/** Which days a calendar rule fires on. Weekdays count from 1, Monday, to 7, Sunday. */
export const CalendarDays = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('daily') }),
  Schema.Struct({ kind: Schema.Literal('weekdays'), days: Schema.Array(Weekday) }),
  Schema.Struct({ kind: Schema.Literal('month-days'), days: Schema.Array(Schema.Int) }),
  Schema.Struct({
    kind: Schema.Literal('nth-weekday'),
    /** 1 to 5 for the first to the fifth, or -1 for the last. */
    n: Schema.Int,
    weekday: Weekday,
  }),
]);
export type CalendarDays = typeof CalendarDays.Type;

/** A Schedule's rule, as the Thread store keeps it. */
export const ScheduleRule = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('interval'),
    minutes: Schema.Number,
    /** The ISO time the interval counts from. The first firing is one interval after it. */
    from: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal('calendar'),
    timeZone: Schema.String,
    /** Local times of day, `HH:MM` on a 24-hour clock. */
    at: Schema.Array(Schema.String),
    on: CalendarDays,
  }),
  Schema.Struct({
    kind: Schema.Literal('cron'),
    expression: Schema.String,
    timeZone: Schema.String,
  }),
]);
export type ScheduleRule = typeof ScheduleRule.Type;

const minute = 60_000;
const day = 86_400_000;
/** How far ahead a rule may first fire: a rule with no firing in this span never fires. */
const horizonDays = 366 * 5;

// ---------------------------------------------------------------- time zones

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Whether `timeZone` names a zone this runtime knows. */
export function isTimeZone(timeZone: string): boolean {
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The wall clock in `timeZone` at `ms`, read as if it were UTC. */
function wallClock(ms: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(ms)) {
    if (part.type !== 'literal') {
      parts[part.type] = Number(part.value);
    }
  }
  return Date.UTC(
    parts['year'],
    parts['month'] - 1,
    parts['day'],
    parts['hour'],
    parts['minute'],
    parts['second'],
  );
}

/**
 * The first instant whose wall clock in `timeZone` reads `wall` (a local time
 * read as UTC), or null when the clock skips that time. Real zones change
 * their offset at most once in three days, so the offsets a day and a half
 * before and after cover both readings of a repeated time.
 */
function firstInstant(wall: number, timeZone: string): number | null {
  const offsets = [wall - 1.5 * day, wall + 1.5 * day].map(
    (probe) => wallClock(probe, timeZone) - probe,
  );
  const instants = offsets.flatMap((offset) =>
    wallClock(wall - offset, timeZone) === wall ? [wall - offset] : [],
  );
  return instants.length === 0 ? null : Math.min(...instants);
}

// ---------------------------------------------------------------- calendar days

interface LocalDate {
  readonly year: number;
  readonly month: number; // 1 to 12
  readonly day: number;
  /** 1, Monday, to 7, Sunday. */
  readonly weekday: number;
  readonly daysInMonth: number;
}

function localDate(wallDay: number): LocalDate {
  const date = new Date(wallDay);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  return {
    year,
    month,
    day: date.getUTCDate(),
    weekday: ((date.getUTCDay() + 6) % 7) + 1,
    daysInMonth: new Date(Date.UTC(year, month, 0)).getUTCDate(),
  };
}

function onCalendarDay(days: CalendarDays, date: LocalDate): boolean {
  switch (days.kind) {
    case 'daily':
      return true;
    case 'weekdays':
      return days.days.includes(date.weekday);
    case 'month-days':
      return days.days.includes(date.day);
    case 'nth-weekday':
      if (date.weekday !== days.weekday) {
        return false;
      }
      return days.n === -1 ? date.day + 7 > date.daysInMonth : Math.ceil(date.day / 7) === days.n;
    default: {
      const _exhaustive: never = days;
      return _exhaustive;
    }
  }
}

const timeOfDay = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after local midnight of `HH:MM`, or null when it is not a time of day. */
function minutesOf(text: string): number | null {
  const match = timeOfDay.exec(text);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

// ---------------------------------------------------------------- cron

interface Cron {
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly monthDays: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  /** 0, Sunday, to 6, Saturday. */
  readonly weekdays: ReadonlySet<number>;
  readonly monthDaysAny: boolean;
  readonly weekdaysAny: boolean;
}

const monthNames = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];
const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

interface CronField {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly names?: ReadonlyArray<string>;
  /** The first value a name stands for: 1 for months, 0 for days. */
  readonly nameBase?: number;
}

const cronFields: ReadonlyArray<CronField> = [
  { label: 'minute', min: 0, max: 59 },
  { label: 'hour', min: 0, max: 23 },
  { label: 'day of month', min: 1, max: 31 },
  { label: 'month', min: 1, max: 12, names: monthNames, nameBase: 1 },
  { label: 'day of week', min: 0, max: 7, names: dayNames, nameBase: 0 },
];

/** One field of a cron expression as a set of values, or why it cannot be read. */
function cronValues(text: string, field: CronField): ReadonlySet<number> | string {
  const values = new Set<number>();
  const value = (token: string): number | null => {
    const named = field.names?.indexOf(token.toUpperCase()) ?? -1;
    if (named !== -1) {
      return named + (field.nameBase ?? 0);
    }
    return /^\d+$/.test(token) ? Number(token) : null;
  };
  for (const item of text.split(',')) {
    const [range = '', stepText, extra] = item.split('/');
    const step = stepText === undefined ? 1 : /^\d+$/.test(stepText) ? Number(stepText) : 0;
    if (extra !== undefined || step < 1) {
      return `The ${field.label} field “${text}” has a step that is not a whole number above 0.`;
    }
    let from: number | null;
    let to: number | null;
    if (range === '*') {
      [from, to] = [field.min, field.max];
    } else {
      const [first = '', last, more] = range.split('-');
      from = value(first);
      to = last === undefined ? (stepText === undefined ? from : field.max) : value(last);
      if (more !== undefined) {
        from = null;
      }
    }
    if (from === null || to === null || from < field.min || to > field.max || from > to) {
      return `The ${field.label} field “${text}” is not a value or range from ${field.min} to ${field.max}.`;
    }
    for (let each = from; each <= to; each += step) {
      values.add(each);
    }
  }
  return values;
}

/** A five-field cron expression, read, or why it cannot be. */
function readCron(expression: string): Cron | string {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return `A cron expression has five fields: minute, hour, day of month, month and day of week. “${expression}” has ${fields.length}.`;
  }
  const read: Array<ReadonlySet<number>> = [];
  for (const [index, field] of cronFields.entries()) {
    const values = cronValues(fields[index], field);
    if (typeof values === 'string') {
      return values;
    }
    read.push(values);
  }
  const [minutes, hours, monthDays, months, days] = read;
  if (!minutes || !hours || !monthDays || !months || !days) {
    return `“${expression}” cannot be read.`;
  }
  return {
    minutes,
    hours,
    monthDays,
    months,
    weekdays: new Set([...days].map((each) => each % 7)),
    monthDaysAny: fields[2] === '*',
    weekdaysAny: fields[4] === '*',
  };
}

function onCronDay(cron: Cron, date: LocalDate): boolean {
  if (!cron.months.has(date.month)) {
    return false;
  }
  const monthDay = cron.monthDays.has(date.day);
  const weekday = cron.weekdays.has(date.weekday % 7);
  // Restricting both fields matches either, as cron does.
  if (!cron.monthDaysAny && !cron.weekdaysAny) {
    return monthDay || weekday;
  }
  return monthDay && weekday;
}

// ---------------------------------------------------------------- firings

/** The local days and times a zoned rule names, as minutes after midnight for each day. */
interface ZonedRule {
  readonly timeZone: string;
  readonly onDay: (date: LocalDate) => boolean;
  readonly minutes: ReadonlyArray<number>;
}

function zonedOf(rule: Exclude<ScheduleRule, { kind: 'interval' }>): ZonedRule | string {
  if (rule.kind === 'calendar') {
    const minutes = rule.at.flatMap((each) => {
      const read = minutesOf(each);
      return read === null ? [] : [read];
    });
    if (minutes.length !== rule.at.length) {
      return `A time of day in ${rule.at.join(', ')} cannot be read.`;
    }
    return {
      timeZone: rule.timeZone,
      onDay: (date) => onCalendarDay(rule.on, date),
      minutes: [...new Set(minutes)].toSorted((a, b) => a - b),
    };
  }
  const cron = readCron(rule.expression);
  if (typeof cron === 'string') {
    return cron;
  }
  const minutes: Array<number> = [];
  for (const hour of [...cron.hours].toSorted((a, b) => a - b)) {
    for (const each of [...cron.minutes].toSorted((a, b) => a - b)) {
      minutes.push(hour * 60 + each);
    }
  }
  return { timeZone: rule.timeZone, onDay: (date) => onCronDay(cron, date), minutes };
}

/**
 * The firings of `rule` after `after` and at or before `until`, in order, at
 * most `limit` of them. A rule that cannot be read has none.
 */
export function firingsBetween(
  rule: ScheduleRule,
  after: number,
  until: number,
  limit: number,
): Array<number> {
  const found: Array<number> = [];
  if (ruleProblem(rule) !== null || until <= after || limit <= 0) {
    return found;
  }
  if (rule.kind === 'interval') {
    const from = Date.parse(rule.from);
    const every = rule.minutes * minute;
    let next = from + Math.max(1, Math.floor((after - from) / every) + 1) * every;
    while (next <= until && found.length < limit) {
      if (next > after) {
        found.push(next);
      }
      next += every;
    }
    return found;
  }
  const zoned = zonedOf(rule);
  if (typeof zoned === 'string') {
    return found;
  }
  // Walk the local days from the one `after` falls on.
  const firstWallDay = Math.floor(wallClock(after, zoned.timeZone) / day) * day;
  for (let wallDay = firstWallDay; found.length < limit; wallDay += day) {
    // Every instant of a later day is past `until`, whatever the offset.
    if (wallDay - 1.5 * day > until) {
      break;
    }
    const date = localDate(wallDay);
    if (!zoned.onDay(date)) {
      continue;
    }
    for (const minutes of zoned.minutes) {
      const instant = firstInstant(wallDay + minutes * minute, zoned.timeZone);
      if (instant !== null && instant > after && instant <= until && found.length < limit) {
        found.push(instant);
      }
    }
  }
  return found.toSorted((a, b) => a - b);
}

/** The first firing of `rule` after `after`, or null when it has none within five years. */
export function nextFiring(rule: ScheduleRule, after: number): number | null {
  return firingsBetween(rule, after, after + horizonDays * day, 1)[0] ?? null;
}

/**
 * Why `rule` cannot be saved, in a sentence the owner and the Agent read, or
 * null when it can.
 */
export function ruleProblem(rule: ScheduleRule): string | null {
  if (rule.kind === 'interval') {
    if (!Number.isInteger(rule.minutes) || rule.minutes < 1) {
      return `An interval is a whole number of minutes, at least 1 minute. ${rule.minutes} is not.`;
    }
    return Number.isNaN(Date.parse(rule.from)) || !rule.from.includes('T')
      ? `The interval's start time “${rule.from}” is not an ISO time.`
      : null;
  }
  if (!isTimeZone(rule.timeZone)) {
    return `“${rule.timeZone}” is not a time zone. Name one such as Europe/Berlin or UTC.`;
  }
  if (rule.kind === 'calendar') {
    if (rule.at.length === 0) {
      return 'A calendar rule needs at least one time of day.';
    }
    const unreadable = rule.at.find((each) => minutesOf(each) === null);
    if (unreadable !== undefined) {
      return `“${unreadable}” is not a time of day. Write it as HH:MM on a 24-hour clock, such as 07:00.`;
    }
    const { on } = rule;
    if (on.kind === 'weekdays' && on.days.length === 0) {
      return 'A weekly calendar rule needs at least one weekday.';
    }
    if (
      on.kind === 'month-days' &&
      (on.days.length === 0 || on.days.some((d) => d < 1 || d > 31))
    ) {
      return 'A monthly calendar rule needs days of the month from 1 to 31.';
    }
    if (on.kind === 'nth-weekday' && on.n !== -1 && (on.n < 1 || on.n > 5)) {
      return 'A calendar rule counts a weekday in its month from 1 to 5, or -1 for the last.';
    }
  } else {
    const cron = readCron(rule.expression);
    if (typeof cron === 'string') {
      return cron;
    }
  }
  // A rule that can be read must also fire.
  const zoned = zonedOf(rule);
  if (typeof zoned === 'string') {
    return zoned;
  }
  const probe = Date.UTC(2027, 0, 1);
  for (let wallDay = probe; wallDay < probe + horizonDays * day; wallDay += day) {
    if (zoned.onDay(localDate(wallDay))) {
      return null;
    }
  }
  return 'This rule never fires: no day in the next five years matches it.';
}
