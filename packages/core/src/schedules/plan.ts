import type { MissedFirings } from './model.ts';
import { firingsBetween } from './rules.ts';
import type { ScheduleRule } from './rules.ts';

// Which due firings of one Schedule start now and which are skipped
// (ADR-0012). A firing is missed when the server was down at its due time or
// the Schedule was at its limit of active executions. The latest due firing
// is on time while it is no older than `onTimeMs`; every earlier one is
// missed. A busy destination Thread never makes a firing missed.

/** One firing to start: its due time, the earlier missed firings it skips, and whether it catches up. */
export interface PlannedFiring {
  readonly dueAt: string;
  readonly skipped: ReadonlyArray<string>;
  readonly catchUp: boolean;
}

export interface FiringPlan {
  readonly start: ReadonlyArray<PlannedFiring>;
  /** Firings to skip without starting anything. */
  readonly skip: ReadonlyArray<string>;
}

/** Bound each batch of skipped firings written to the log. */
const maxDue = 10_000;

export function planFirings({
  rule,
  cursor,
  missed,
  capacity,
  now,
  onTimeMs,
}: {
  readonly rule: ScheduleRule;
  /** The last firing claimed or skipped, or when the rule started counting. */
  readonly cursor: string;
  readonly missed: MissedFirings;
  /** How many more executions may start: the limit less those running or waiting. */
  readonly capacity: number;
  readonly now: number;
  readonly onTimeMs: number;
}): FiringPlan {
  if (capacity < 1 && missed !== 'skip') {
    return { start: [], skip: [] };
  }
  // Look one firing ahead so a page boundary never masquerades as the latest firing.
  const due = firingsBetween(
    rule,
    Date.parse(cursor),
    now,
    missed === 'replay' ? capacity + 1 : maxDue + 1,
  ).map((ms) => new Date(ms).toISOString());
  if (due.length > maxDue && missed !== 'replay') {
    return { start: [], skip: due.slice(0, maxDue) };
  }
  const latest = due.at(-1);
  if (latest === undefined) {
    return { start: [], skip: [] };
  }
  const onTime = now - Date.parse(latest) <= onTimeMs;
  const earlier = due.slice(0, -1);
  switch (missed) {
    case 'latest':
      return {
        start: [{ dueAt: latest, skipped: earlier, catchUp: !onTime || earlier.length > 0 }],
        skip: [],
      };
    case 'skip':
      return capacity >= 1 && onTime
        ? { start: [{ dueAt: latest, skipped: earlier, catchUp: false }], skip: [] }
        : { start: [], skip: due };
    case 'replay':
      return {
        start: due.slice(0, Math.max(0, capacity)).map((dueAt) => ({
          dueAt,
          skipped: [],
          catchUp: dueAt !== latest || !onTime,
        })),
        skip: [],
      };
    default: {
      const _exhaustive: never = missed;
      return _exhaustive;
    }
  }
}
