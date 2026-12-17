import { expect, test } from 'vite-plus/test';
import { firingsBetween, nextFiring, ruleProblem } from '../src/schedules/rules.ts';
import type { ScheduleRule } from '../src/schedules/rules.ts';

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();
const between = (rule: ScheduleRule, from: string, until: string) =>
  firingsBetween(rule, at(from), at(until), 100).map(iso);

const berlin = 'Europe/Berlin';

test('a 90-minute interval fires every 90 minutes of elapsed time from its start', () => {
  const rule: ScheduleRule = { kind: 'interval', minutes: 90, from: '2027-01-04T06:00:00.000Z' };
  expect(between(rule, '2027-01-04T06:00:00.000Z', '2027-01-04T11:00:00.000Z')).toEqual([
    '2027-01-04T07:30:00.000Z',
    '2027-01-04T09:00:00.000Z',
    '2027-01-04T10:30:00.000Z',
  ]);
});

test('a 90-minute interval stays 90 minutes across both changes of the UTC offset', () => {
  const rule: ScheduleRule = { kind: 'interval', minutes: 90, from: '2027-03-27T22:30:00.000Z' };
  // Europe/Berlin moves from +01:00 to +02:00 at 01:00 UTC on 2027-03-28.
  expect(between(rule, '2027-03-27T23:00:00.000Z', '2027-03-28T03:00:00.000Z')).toEqual([
    '2027-03-28T00:00:00.000Z',
    '2027-03-28T01:30:00.000Z',
    '2027-03-28T03:00:00.000Z',
  ]);
  const autumn: ScheduleRule = { kind: 'interval', minutes: 90, from: '2027-10-30T22:30:00.000Z' };
  // And back to +01:00 at 01:00 UTC on 2027-10-31.
  expect(between(autumn, '2027-10-30T23:00:00.000Z', '2027-10-31T03:00:00.000Z')).toEqual([
    '2027-10-31T00:00:00.000Z',
    '2027-10-31T01:30:00.000Z',
    '2027-10-31T03:00:00.000Z',
  ]);
});

test('weekdays at 07:00 local time skip the weekend and follow the offset', () => {
  const rule: ScheduleRule = {
    kind: 'calendar',
    timeZone: berlin,
    at: ['07:00'],
    on: { kind: 'weekdays', days: [1, 2, 3, 4, 5] },
  };
  // 2027-03-26 is a Friday; Berlin is +01:00 before 2027-03-28 and +02:00 after.
  expect(between(rule, '2027-03-26T00:00:00.000Z', '2027-03-31T00:00:00.000Z')).toEqual([
    '2027-03-26T06:00:00.000Z',
    '2027-03-29T05:00:00.000Z',
    '2027-03-30T05:00:00.000Z',
  ]);
});

test('the first Monday of each month fires once a month', () => {
  const rule: ScheduleRule = {
    kind: 'calendar',
    timeZone: berlin,
    at: ['09:00'],
    on: { kind: 'nth-weekday', n: 1, weekday: 1 },
  };
  expect(between(rule, '2027-01-15T00:00:00.000Z', '2027-05-01T00:00:00.000Z')).toEqual([
    '2027-02-01T08:00:00.000Z',
    '2027-03-01T08:00:00.000Z',
    '2027-04-05T07:00:00.000Z',
  ]);
});

test('a five-field cron rule fires at its known times in its time zone', () => {
  const rule: ScheduleRule = { kind: 'cron', expression: '15 8-9 * * MON-FRI', timeZone: berlin };
  expect(between(rule, '2027-01-08T00:00:00.000Z', '2027-01-12T00:00:00.000Z')).toEqual([
    '2027-01-08T07:15:00.000Z',
    '2027-01-08T08:15:00.000Z',
    '2027-01-11T07:15:00.000Z',
    '2027-01-11T08:15:00.000Z',
  ]);
  // A restricted day of month and day of week match either, as cron does.
  const either: ScheduleRule = { kind: 'cron', expression: '0 12 1 * 0', timeZone: 'UTC' };
  expect(between(either, '2027-01-30T00:00:00.000Z', '2027-02-08T00:00:00.000Z')).toEqual([
    '2027-01-31T12:00:00.000Z',
    '2027-02-01T12:00:00.000Z',
    '2027-02-07T12:00:00.000Z',
  ]);
});

const at0230: ReadonlyArray<ScheduleRule> = [
  { kind: 'calendar', timeZone: berlin, at: ['02:30'], on: { kind: 'daily' } },
  { kind: 'cron', expression: '30 2 * * *', timeZone: berlin },
];

test.each(at0230)(
  '02:30 in Berlin is skipped on 2027-03-28 and fires once on 2027-10-31 (%o)',
  (rule) => {
    expect(between(rule, '2027-03-27T00:00:00.000Z', '2027-03-30T00:00:00.000Z')).toEqual([
      '2027-03-27T01:30:00.000Z',
      '2027-03-29T00:30:00.000Z',
    ]);
    expect(between(rule, '2027-10-30T00:00:00.000Z', '2027-11-02T00:00:00.000Z')).toEqual([
      '2027-10-30T00:30:00.000Z',
      '2027-10-31T00:30:00.000Z',
      '2027-11-01T01:30:00.000Z',
    ]);
  },
);

test.each(at0230)(
  'a restart between the two 02:30s of 2027-10-31 does not fire again (%o)',
  (rule) => {
    // The cursor a restart reads back is the firing it already claimed.
    expect(iso(nextFiring(rule, at('2027-10-31T00:30:00.000Z'))!)).toBe('2027-11-01T01:30:00.000Z');
    expect(between(rule, '2027-10-31T00:30:00.000Z', '2027-10-31T23:00:00.000Z')).toEqual([]);
  },
);

test('rules are checked before they are saved', () => {
  expect(ruleProblem({ kind: 'interval', minutes: 0, from: '2027-01-01T00:00:00.000Z' })).toMatch(
    /at least 1 minute/,
  );
  expect(ruleProblem({ kind: 'interval', minutes: 90, from: 'yesterday' })).toMatch(/start time/);
  expect(
    ruleProblem({
      kind: 'calendar',
      timeZone: 'Mars/Olympus',
      at: ['07:00'],
      on: { kind: 'daily' },
    }),
  ).toMatch(/time zone/);
  expect(
    ruleProblem({ kind: 'calendar', timeZone: berlin, at: ['25:00'], on: { kind: 'daily' } }),
  ).toMatch(/25:00/);
  expect(
    ruleProblem({ kind: 'calendar', timeZone: berlin, at: [], on: { kind: 'daily' } }),
  ).toMatch(/time of day/);
  expect(ruleProblem({ kind: 'cron', expression: '* * *', timeZone: berlin })).toMatch(
    /five fields/,
  );
  expect(ruleProblem({ kind: 'cron', expression: '61 * * * *', timeZone: berlin })).toMatch(/61/);
  expect(ruleProblem({ kind: 'cron', expression: '0 0 31 2 *', timeZone: berlin })).toMatch(
    /never/,
  );
  expect(ruleProblem({ kind: 'cron', expression: '*/15 6-18 * 1,6 1-5', timeZone: berlin })).toBe(
    null,
  );
});
