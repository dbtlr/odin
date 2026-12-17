// @vitest-environment jsdom
// When to run (DESIGN.md, "Editing"): every rule the store supports can be
// read back, edited and saved, and an entry that cannot be saved says why
// and keeps what the owner typed.
import { ScheduleRule } from '@odin/core/schedules/rules';
import { Schema } from 'effect';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { openChat } from './chat-fixture.tsx';
import { setupPopups } from './popup-fixture.ts';
import { schedule, serve, view } from './schedule-fixture.ts';

beforeAll(setupPopups);
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const berlin = 'Europe/Berlin';
const decodePosted = Schema.decodeUnknownSync(
  Schema.Struct({ draft: Schema.Struct({ rule: ScheduleRule }) }),
);

/** Opens When to run from Edit Schedule for a Schedule with `rule`, and records what Save sends. */
async function openTiming(rule: ScheduleRule) {
  const saved = schedule({ id: 'disk' });
  const withRule = { ...saved, definition: { ...saved.definition, rule } };
  const posted = serve(() => view({ schedules: [withRule] }), {
    change: () => Response.json({ schedule: withRule }),
  });
  const opened = await openChat({
    url: '/chat?schedules=true&schedule=disk&page=timing&from=edit',
  });
  await screen.findByRole('heading', { name: 'When to run' });
  return { ...opened, posted };
}

/** Applies the timing, saves Edit Schedule, and answers the rule Save sent. */
async function applyAndSave(
  user: Awaited<ReturnType<typeof openTiming>>['user'],
  posted: Array<unknown>,
) {
  await user.click(screen.getByRole('button', { name: 'Apply timing' }));
  await user.click(await screen.findByRole('button', { name: 'Save' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  const [body] = posted;
  return decodePosted(body).draft.rule;
}

async function choose(
  user: Awaited<ReturnType<typeof openTiming>>['user'],
  label: string,
  option: string,
) {
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
}

test('a custom whole-minute interval such as 90 can be chosen, shown again and saved', async () => {
  const { user, posted } = await openTiming({
    kind: 'interval',
    minutes: 60,
    from: '2027-01-04T06:00:00.000Z',
  });
  await choose(user, 'Every', 'Custom');
  const minutes = screen.getByRole('textbox', { name: 'Minutes' });
  await user.clear(minutes);
  await user.type(minutes, '90');
  expect(await applyAndSave(user, posted)).toEqual({
    kind: 'interval',
    minutes: 90,
    from: '2027-01-04T06:00:00.000Z',
  });
});

test('a saved 90-minute interval reads back as Custom, and a fraction is refused where it was typed', async () => {
  const { user } = await openTiming({
    kind: 'interval',
    minutes: 90,
    from: '2027-01-04T06:00:00.000Z',
  });
  expect(screen.getByRole('combobox', { name: 'Every' }).textContent).toContain('Custom');
  const minutes = screen.getByRole<HTMLInputElement>('textbox', { name: 'Minutes' });
  expect(minutes.value).toBe('90');
  await user.clear(minutes);
  await user.type(minutes, '1.5');
  expect(screen.getByText('Write a whole number of minutes, 1 or more, such as 90.')).toBeTruthy();
  expect(minutes.value).toBe('1.5');
  expect(screen.getByRole('button', { name: 'Apply timing' }).hasAttribute('disabled')).toBe(true);
});

test('several times can be typed with commas, and a time that is not HH:MM says how to write it', async () => {
  const { user, posted } = await openTiming({
    kind: 'calendar',
    timeZone: berlin,
    at: ['07:00'],
    on: { kind: 'daily' },
  });
  const times = screen.getByRole<HTMLInputElement>('textbox', { name: 'Times' });
  await user.clear(times);
  await user.type(times, '07:00, 7am');
  expect(times.value).toBe('07:00, 7am');
  expect(
    screen.getByText(
      '“7am” is not a time. Write times as HH:MM on a 24-hour clock, such as 07:00, 12:30.',
    ),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Apply timing' }).hasAttribute('disabled')).toBe(true);
  await user.clear(times);
  await user.type(times, '07:00, 12:30');
  expect(times.value).toBe('07:00, 12:30');
  expect(await applyAndSave(user, posted)).toEqual({
    kind: 'calendar',
    timeZone: berlin,
    at: ['07:00', '12:30'],
    on: { kind: 'daily' },
  });
});

test('days of the month read back with their times and zone, and save as edited', async () => {
  const { user, posted } = await openTiming({
    kind: 'calendar',
    timeZone: 'America/New_York',
    at: ['08:00', '20:00'],
    on: { kind: 'month-days', days: [1, 15] },
  });
  expect(screen.getByRole('combobox', { name: 'Days' }).textContent).toContain('Days of the month');
  const days = screen.getByRole<HTMLInputElement>('textbox', { name: 'Days of the month' });
  expect(days.value).toBe('1, 15');
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Times' }).value).toBe(
    '08:00, 20:00',
  );
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Time zone' }).value).toBe(
    'America/New_York',
  );
  await user.type(days, ', 32');
  expect(
    screen.getByText('“32” is not a day of the month. Use days from 1 to 31, such as 1, 15.'),
  ).toBeTruthy();
  await user.clear(days);
  await user.type(days, '1, 15, 28');
  expect(await applyAndSave(user, posted)).toEqual({
    kind: 'calendar',
    timeZone: 'America/New_York',
    at: ['08:00', '20:00'],
    on: { kind: 'month-days', days: [1, 15, 28] },
  });
});

test('the first Monday of each month reads back, and can become the last Friday', async () => {
  const { user, posted } = await openTiming({
    kind: 'calendar',
    timeZone: berlin,
    at: ['09:00'],
    on: { kind: 'nth-weekday', n: 1, weekday: 1 },
  });
  expect(screen.getByRole('combobox', { name: 'Days' }).textContent).toContain(
    'A weekday of the month',
  );
  expect(screen.getByRole('combobox', { name: 'Which' }).textContent).toContain('First');
  expect(screen.getByRole('combobox', { name: 'Weekday' }).textContent).toContain('Monday');
  await choose(user, 'Which', 'Last');
  await choose(user, 'Weekday', 'Friday');
  expect(await applyAndSave(user, posted)).toEqual({
    kind: 'calendar',
    timeZone: berlin,
    at: ['09:00'],
    on: { kind: 'nth-weekday', n: -1, weekday: 5 },
  });
});

test('choosing a weekday of the month starts at the first Monday', async () => {
  const { user, posted } = await openTiming({
    kind: 'calendar',
    timeZone: berlin,
    at: ['09:00'],
    on: { kind: 'daily' },
  });
  await choose(user, 'Days', 'A weekday of the month');
  expect(await applyAndSave(user, posted)).toMatchObject({
    on: { kind: 'nth-weekday', n: 1, weekday: 1 },
  });
});

test('a custom set of weekdays reads back as chosen weekdays, and needs one day at least', async () => {
  const { user, posted } = await openTiming({
    kind: 'calendar',
    timeZone: berlin,
    at: ['09:00'],
    on: { kind: 'weekdays', days: [2, 4] },
  });
  expect(screen.getByRole('combobox', { name: 'Days' }).textContent).toContain('Chosen weekdays');
  const group = screen.getByRole('group', { name: 'Weekdays' });
  const checked = (name: string) =>
    within(group).getByRole('checkbox', { name }).getAttribute('aria-checked') === 'true';
  expect(
    ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].filter(checked),
  ).toEqual(['Tuesday', 'Thursday']);
  await user.click(within(group).getByRole('checkbox', { name: 'Tuesday' }));
  await user.click(within(group).getByRole('checkbox', { name: 'Thursday' }));
  expect(screen.getByText('Choose at least one weekday.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Apply timing' }).hasAttribute('disabled')).toBe(true);
  await user.click(within(group).getByRole('checkbox', { name: 'Monday' }));
  await user.click(within(group).getByRole('checkbox', { name: 'Wednesday' }));
  await user.click(within(group).getByRole('checkbox', { name: 'Friday' }));
  expect(await applyAndSave(user, posted)).toMatchObject({
    on: { kind: 'weekdays', days: [1, 3, 5] },
  });
});

test('a cron rule keeps its zone, and leaving a page unchanged changes nothing', async () => {
  const { user, posted } = await openTiming({
    kind: 'cron',
    expression: '30 2 * * 1-5',
    timeZone: 'Asia/Tokyo',
  });
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Cron expression' }).value).toBe(
    '30 2 * * 1-5',
  );
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Time zone' }).value).toBe(
    'Asia/Tokyo',
  );
  expect(screen.queryByRole('button', { name: 'Apply timing' })).toBeNull();
  await choose(user, 'Repeat', 'Calendar');
  await choose(user, 'Repeat', 'Cron expression');
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Time zone' }).value).toBe(
    'Asia/Tokyo',
  );
  expect(posted).toEqual([]);
});

test('a cron expression or time zone that cannot be saved is marked where it was typed, and holds Apply', async () => {
  const { user, posted } = await openTiming({
    kind: 'cron',
    expression: '30 2 * * 1-5',
    timeZone: 'Asia/Tokyo',
  });
  const cron = screen.getByRole<HTMLInputElement>('textbox', { name: 'Cron expression' });
  const zone = screen.getByRole<HTMLInputElement>('textbox', { name: 'Time zone' });
  await user.clear(cron);
  await user.type(cron, '61 * * * *');
  expect(cron.value).toBe('61 * * * *');
  expect(cron.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('alert').textContent).toMatch(/minute/i);
  expect(screen.getByRole('button', { name: 'Apply timing' }).hasAttribute('disabled')).toBe(true);
  await user.clear(zone);
  await user.type(zone, 'Imaginary/Zone');
  // Each field keeps its own explanation while both are wrong.
  expect(cron.getAttribute('aria-invalid')).toBe('true');
  expect(zone.getAttribute('aria-invalid')).toBe('true');
  const [cronAlert, zoneAlert] = screen.getAllByRole('alert').map((alert) => alert.textContent);
  expect(cronAlert).toMatch(/minute/i);
  expect(zoneAlert).toBe(
    '“Imaginary/Zone” is not a time zone. Name one such as Europe/Berlin or UTC.',
  );
  expect(screen.getByRole('button', { name: 'Apply timing' }).hasAttribute('disabled')).toBe(true);
  await user.clear(cron);
  await user.type(cron, '0 7 * * *');
  expect(cron.getAttribute('aria-invalid')).toBeNull();
  expect(zone.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('alert').textContent).toBe(
    '“Imaginary/Zone” is not a time zone. Name one such as Europe/Berlin or UTC.',
  );
  expect(screen.getByRole('button', { name: 'Apply timing' }).hasAttribute('disabled')).toBe(true);
  await user.clear(zone);
  await user.type(zone, 'Europe/Berlin');
  expect(await applyAndSave(user, posted)).toEqual({
    kind: 'cron',
    expression: '0 7 * * *',
    timeZone: 'Europe/Berlin',
  });
});

test('Chosen weekdays from Weekdays shows its checks, and keeps them while the set matches a preset', async () => {
  const { user, posted } = await openTiming({
    kind: 'calendar',
    on: { kind: 'weekdays', days: [1, 2, 3, 4, 5] },
    at: ['07:00'],
    timeZone: berlin,
  });
  await choose(user, 'Days', 'Chosen weekdays');
  const weekdays = within(screen.getByRole('group', { name: 'Weekdays' }));
  expect(weekdays.getByRole('checkbox', { name: 'Friday' }).getAttribute('aria-checked')).toBe(
    'true',
  );
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
    await user.click(weekdays.getByRole('checkbox', { name: day }));
  }
  await user.click(weekdays.getByRole('checkbox', { name: 'Saturday' }));
  await user.click(weekdays.getByRole('checkbox', { name: 'Sunday' }));
  expect(screen.getByRole('combobox', { name: 'Days' }).textContent).toContain('Chosen weekdays');
  expect(await applyAndSave(user, posted)).toEqual({
    kind: 'calendar',
    on: { kind: 'weekdays', days: [6, 7] },
    at: ['07:00'],
    timeZone: berlin,
  });
});
