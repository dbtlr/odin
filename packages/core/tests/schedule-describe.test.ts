import { expect, test } from 'vite-plus/test';
import { describeRule } from '../src/schedules/describe.ts';

const from = '2027-01-04T06:00:00.000Z';

test('an interval reads in whole hours, days or minutes', () => {
  expect(describeRule({ kind: 'interval', minutes: 60, from })).toBe('every hour');
  expect(describeRule({ kind: 'interval', minutes: 180, from })).toBe('every 3 hours');
  expect(describeRule({ kind: 'interval', minutes: 90, from })).toBe('every 90 minutes');
  expect(describeRule({ kind: 'interval', minutes: 1440, from })).toBe('every day');
  expect(describeRule({ kind: 'interval', minutes: 2880, from })).toBe('every 2 days');
  expect(describeRule({ kind: 'interval', minutes: 1, from })).toBe('every minute');
});

test('a calendar rule names its days and times, and its zone when asked', () => {
  const zone = 'Europe/Berlin';
  expect(
    describeRule({
      kind: 'calendar',
      timeZone: zone,
      at: ['12:30'],
      on: { kind: 'weekdays', days: [1, 2, 3, 4, 5] },
    }),
  ).toBe('weekdays at 12:30');
  expect(
    describeRule(
      { kind: 'calendar', timeZone: zone, at: ['16:00'], on: { kind: 'weekdays', days: [5] } },
      { zone: true },
    ),
  ).toBe('Fridays at 16:00 in Europe/Berlin');
  expect(
    describeRule({
      kind: 'calendar',
      timeZone: zone,
      at: ['07:00', '19:00'],
      on: { kind: 'daily' },
    }),
  ).toBe('every day at 07:00 and 19:00');
  expect(
    describeRule({
      kind: 'calendar',
      timeZone: zone,
      at: ['09:00'],
      on: { kind: 'weekdays', days: [6, 7] },
    }),
  ).toBe('weekends at 09:00');
  expect(
    describeRule({
      kind: 'calendar',
      timeZone: zone,
      at: ['09:00'],
      on: { kind: 'weekdays', days: [1, 4] },
    }),
  ).toBe('Mondays and Thursdays at 09:00');
  expect(
    describeRule({
      kind: 'calendar',
      timeZone: zone,
      at: ['08:00'],
      on: { kind: 'month-days', days: [1, 15] },
    }),
  ).toBe('the 1st and 15th of each month at 08:00');
  expect(
    describeRule({
      kind: 'calendar',
      timeZone: zone,
      at: ['08:00'],
      on: { kind: 'nth-weekday', n: -1, weekday: 5 },
    }),
  ).toBe('the last Friday of each month at 08:00');
  expect(
    describeRule({
      kind: 'calendar',
      timeZone: zone,
      at: ['08:00'],
      on: { kind: 'nth-weekday', n: 2, weekday: 1 },
    }),
  ).toBe('the second Monday of each month at 08:00');
});

test('a cron rule quotes its expression', () => {
  expect(
    describeRule(
      { kind: 'cron', expression: '30 2 * * *', timeZone: 'Europe/Berlin' },
      { zone: true },
    ),
  ).toBe('cron “30 2 * * *” in Europe/Berlin');
});
