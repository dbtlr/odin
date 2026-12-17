import { Link } from '@tanstack/react-router';
import type { ScheduleView } from '../../schedule-api.ts';
import { StateGlyph } from '../settings/glyphs.tsx';
import { TopicIcon } from '../chat/topic-icon.tsx';
import { ruleGlyph, ruleLabel, upcoming } from './format.ts';
import type { SchedulePlace } from './place.ts';
import { placeSearch } from './place.ts';

/** Soonest next firing first, then by name. */
const soonest = (a: ScheduleView, b: ScheduleView) =>
  (a.nextFiring ?? '9').localeCompare(b.nextFiring ?? '9') ||
  a.definition.name.localeCompare(b.definition.name);

/** The list's groups of Schedules, in order. */
function groupsOf(schedules: ReadonlyArray<ScheduleView>) {
  return [
    ['Needs you', schedules.filter((s) => s.waiting > 0)],
    [
      'Up next',
      schedules.filter((s) => s.waiting === 0 && s.status === 'active').toSorted(soonest),
    ],
    ['Paused', schedules.filter((s) => s.waiting === 0 && s.status === 'paused')],
  ] as const;
}

/**
 * The list of Schedules, in the list's region (DESIGN.md, "The list of
 * Schedules"): its title row with New, then Needs you, Up next and Paused.
 */
export function ScheduleList({
  schedules,
  open,
  thread,
}: {
  readonly schedules: ReadonlyArray<ScheduleView> | undefined;
  /** The Schedule whose page is open, which takes the open row. */
  readonly open?: string;
  readonly thread?: string;
}) {
  const link = (place: SchedulePlace) => placeSearch(thread, place);
  return (
    <nav aria-label="Schedules" className="schedule-list">
      <div className="schedule-title">
        <h2 className="settings-title">Schedules</h2>
        <Link className="text-action new-schedule" to="/chat" search={link({ page: 'new' })}>
          <TopicIcon name="plus" />
          New
        </Link>
      </div>
      {schedules === undefined ? (
        <p className="loading">Loading Schedules…</p>
      ) : schedules.length === 0 ? (
        <p className="empty-list">No Schedules yet.</p>
      ) : (
        groupsOf(schedules).map(
          ([title, group]) =>
            group.length > 0 && (
              <section key={title} className={title === 'Needs you' ? 'needs' : undefined}>
                <h2>{title}</h2>
                {group.map((schedule) => (
                  <div
                    key={schedule.id}
                    className="thread-row schedule-row"
                    data-schedule={schedule.id}
                    data-open={schedule.id === open}
                  >
                    <Link
                      to="/chat"
                      search={link({ schedule: schedule.id })}
                      aria-current={schedule.id === open ? 'page' : undefined}
                    >
                      <span className="row-label">
                        <span>{schedule.definition.name}</span>
                        {schedule.status === 'active' && schedule.nextFiring !== null && (
                          <time dateTime={schedule.nextFiring}>
                            {upcoming(schedule.nextFiring)}
                          </time>
                        )}
                      </span>
                      <span className="row-status">
                        {schedule.waiting > 0 ? (
                          <>
                            <StateGlyph list="waiting.approval" />
                            Needs your approval
                          </>
                        ) : (
                          <>
                            <span className="rule-glyph" aria-hidden="true">
                              <TopicIcon name={ruleGlyph(schedule)} />
                            </span>
                            {ruleLabel(schedule.definition.rule)}
                          </>
                        )}
                      </span>
                    </Link>
                  </div>
                ))}
              </section>
            ),
        )
      )}
    </nav>
  );
}
