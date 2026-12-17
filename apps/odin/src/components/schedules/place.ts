import { Schema } from 'effect';

// Where the owner is within Schedules, as the chat page's address holds it,
// so a reload, the back button and a notification's link land on the same
// page (DESIGN.md, "Schedules").

/** A page under a Schedule, or New Schedule. A Schedule with no page shows its own page. */
export const SchedulePage = Schema.Literals([
  'history',
  'run',
  'edit',
  'timing',
  'access',
  'action',
  'new',
]);
export type SchedulePage = typeof SchedulePage.Type;

/** The page a sub-page applies its change to: Edit Schedule or New Schedule; none saves at once. */
export const ScheduleFrom = Schema.Literals(['edit', 'new']);
export type ScheduleFrom = typeof ScheduleFrom.Type;

export interface SchedulePlace {
  readonly schedule?: string;
  readonly page?: SchedulePage;
  readonly run?: string;
  readonly from?: ScheduleFrom;
}

/** The chat page's search for `place` in Schedules, keeping the open Thread. */
export function placeSearch(thread: string | undefined, place: SchedulePlace) {
  return {
    thread,
    schedules: true as const,
    schedule: place.schedule,
    page: place.page,
    run: place.run,
    from: place.from,
    settings: undefined,
    settled: undefined,
  };
}
