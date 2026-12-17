import { useCallback, useState } from 'react';
import { Notice } from '../chat/composer.tsx';
import type { Draft, Drafts } from './schedule-form.tsx';
import { AccessPage, ActionPage, ScheduleForm, TimingPage } from './schedule-form.tsx';
import type { PageContext } from './schedule-pages.tsx';
import { RunHistory, RunPage, ScheduleOverview } from './schedule-pages.tsx';
import type { SchedulePlace } from './place.ts';
import type { useSchedules } from './use-schedules.ts';

/** The drafts of Schedules on this page, kept across its pages until saved or discarded. */
export function useScheduleDrafts(): Drafts {
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const set = useCallback((key: string, draft: Draft | undefined) => {
    setDrafts((old) => {
      const next = new Map(old);
      if (draft === undefined) {
        next.delete(key);
      } else {
        next.set(key, draft);
      }
      return next;
    });
  }, []);
  return { get: (key) => drafts.get(key), set };
}

/**
 * The Schedule page open in the Thread's region (DESIGN.md, "Schedules"),
 * chosen by the address: New Schedule, a Schedule's page, its run history,
 * one run, or a page of its form. At desktop width with none chosen, the
 * first Schedule's page opens.
 */
export function ScheduleRegion({
  place,
  state,
  drafts,
  thread,
  phone,
  name,
  go,
}: {
  readonly place: SchedulePlace;
  readonly state: ReturnType<typeof useSchedules>;
  readonly drafts: Drafts;
  readonly thread?: string;
  readonly phone: boolean;
  readonly name: string;
  readonly go: (place: SchedulePlace) => void;
}) {
  const { data, error, refresh } = state;
  if (data === undefined) {
    return (
      <div className="reading">
        <div className="column settings-page">
          {error ? <Notice text={error} /> : <p className="loading">Loading Schedules…</p>}
        </div>
      </div>
    );
  }
  const context: PageContext = { data, thread, phone, name, refresh, go };
  const schedule = data.schedules.find((each) => each.id === place.schedule);
  const from = place.from;
  let page;
  if (place.page === 'new' || (place.schedule === undefined && place.page !== undefined)) {
    page =
      place.page === 'timing' ? (
        <TimingPage context={context} drafts={drafts} from={from ?? 'new'} />
      ) : place.page === 'access' ? (
        <AccessPage context={context} drafts={drafts} from={from ?? 'new'} />
      ) : place.page === 'action' ? (
        <ActionPage context={context} drafts={drafts} from={from ?? 'new'} />
      ) : (
        <ScheduleForm context={context} drafts={drafts} />
      );
  } else if (schedule === undefined) {
    page = (
      <div className="column settings-page schedule-page">
        <p className="section-line">
          {place.schedule === undefined
            ? data.schedules.length === 0
              ? `No Schedules yet. Choose New, or ask ${name} in a Thread to set one up.`
              : 'Choose a Schedule.'
            : 'This Schedule was deleted. Its reports stay in their Thread.'}
        </p>
      </div>
    );
  } else {
    switch (place.page) {
      case 'history':
        page = (
          <RunHistory
            context={context}
            schedule={schedule}
            runs={state.current ? data.executions : undefined}
            earlier={{
              more: state.current && data.moreRuns,
              loading: state.loadingEarlier,
              load: state.loadEarlier,
            }}
          />
        );
        break;
      case 'run':
        page =
          data.execution && data.execution.id === place.run ? (
            <RunPage context={context} schedule={schedule} run={data.execution} />
          ) : (
            <div className="column settings-page">
              <p className="loading">
                {state.current ? 'This run is not part of this Schedule.' : 'Loading the run…'}
              </p>
            </div>
          );
        break;
      case 'edit':
        page = (
          <ScheduleForm key={schedule.id} context={context} drafts={drafts} schedule={schedule} />
        );
        break;
      case 'timing':
        page = (
          <TimingPage
            key={schedule.id}
            context={context}
            drafts={drafts}
            schedule={schedule}
            from={from}
          />
        );
        break;
      case 'access':
        page = (
          <AccessPage
            key={schedule.id}
            context={context}
            drafts={drafts}
            schedule={schedule}
            from={from}
          />
        );
        break;
      case 'action':
        page = (
          <ActionPage
            key={schedule.id}
            context={context}
            drafts={drafts}
            schedule={schedule}
            from={from}
          />
        );
        break;
      default:
        page = (
          <ScheduleOverview
            context={context}
            schedule={schedule}
            runs={state.current ? data.executions : undefined}
          />
        );
    }
  }
  return <div className="reading">{page}</div>;
}
