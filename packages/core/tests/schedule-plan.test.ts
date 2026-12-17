import { expect, test } from 'vite-plus/test';
import { planFirings } from '../src/schedules/plan.ts';
import type { MissedFirings } from '../src/schedules/model.ts';

// Three firings of a 90-minute interval fell due during downtime: 07:30,
// 09:00 and 10:30. The server is back at 11:00.
const rule = { kind: 'interval', minutes: 90, from: '2027-01-04T06:00:00.000Z' } as const;
const cursor = '2027-01-04T06:00:00.000Z';
const back = Date.parse('2027-01-04T11:00:00.000Z');
const due = ['2027-01-04T07:30:00.000Z', '2027-01-04T09:00:00.000Z', '2027-01-04T10:30:00.000Z'];

const plan = (missed: MissedFirings, capacity: number, now = back) =>
  planFirings({ rule, cursor, missed, capacity, now, onTimeMs: 60_000 });

test('after downtime the default runs the latest missed firing alone and skips the rest', () => {
  expect(plan('latest', 1)).toEqual({
    start: [{ dueAt: due[2], skipped: [due[0], due[1]], catchUp: true }],
    skip: [],
  });
});

test('skip runs none of the missed firings', () => {
  expect(plan('skip', 1)).toEqual({ start: [], skip: due });
});

test('replay runs every missed firing in order, within capacity', () => {
  expect(plan('replay', 3)).toEqual({
    start: due.map((dueAt) => ({ dueAt, skipped: [], catchUp: true })),
    skip: [],
  });
  expect(plan('replay', 2).start.map(({ dueAt }) => dueAt)).toEqual([due[0], due[1]]);
});

test('at capacity, latest waits, skip skips, and replay waits', () => {
  expect(plan('latest', 0)).toEqual({ start: [], skip: [] });
  expect(plan('skip', 0)).toEqual({ start: [], skip: due });
  expect(plan('replay', 0)).toEqual({ start: [], skip: [] });
});

test('a firing on time runs as an ordinary firing under every rule', () => {
  const onTime = Date.parse('2027-01-04T07:30:20.000Z');
  for (const missed of ['latest', 'skip', 'replay'] as const) {
    expect(plan(missed, 1, onTime)).toEqual({
      start: [{ dueAt: due[0], skipped: [], catchUp: false }],
      skip: [],
    });
  }
});

test('nothing is due before the next firing', () => {
  expect(plan('latest', 1, Date.parse('2027-01-04T07:00:00.000Z'))).toEqual({
    start: [],
    skip: [],
  });
});

test('latest never executes an intermediate firing when downtime spans multiple batches', () => {
  const everyMinute = { ...rule, minutes: 1 };
  const now = Date.parse(cursor) + 10_003 * 60_000;
  const batch = (after: string) =>
    planFirings({
      rule: everyMinute,
      cursor: after,
      missed: 'latest',
      capacity: 1,
      now,
      onTimeMs: 60_000,
    });
  const first = batch(cursor);
  expect(first.start.map(({ dueAt }) => dueAt)).toEqual([]);
  expect(first.skip).toHaveLength(10_000);
  const last = batch(first.skip[9999]);
  expect(last.start.map(({ dueAt }) => dueAt)).toEqual([new Date(now).toISOString()]);
  expect(last.start[0].skipped).toHaveLength(2);
});
