import { Schema } from 'effect';
import { useCallback, useEffect, useState } from 'react';
import { SchedulesView, ScheduleView } from '../../schedule-api.ts';
import type { ScheduleChange } from '../../schedule-api.ts';
import { explanation } from '../chat/use-threads.ts';

// The owner's Schedules as the chat page reads them: polled like the
// Thread list, so a change made in another tab or by the Agent shows here.

const decodeView = Schema.decodeUnknownSync(SchedulesView);
const decodeChanged = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({ schedule: ScheduleView }),
    Schema.Struct({ deleted: Schema.String }),
  ]),
);
const isExplanation = Schema.is(Schema.Struct({ error: Schema.String }));

/** How many more runs each "Load earlier runs" asks for; the server's page. */
const runsPage = 40;

/**
 * Reads `/api/schedules` while `enabled`, with one Schedule's runs and one run
 * when named. Earlier runs load by widening the window the poll reads, so a
 * refresh replaces the list rather than adding to it, and a new run at the
 * top never repeats one below.
 */
export function useSchedules({
  enabled,
  scheduleId,
  executionId,
}: {
  readonly enabled: boolean;
  readonly scheduleId?: string;
  readonly executionId?: string;
}) {
  const [view, setView] = useState<{ key: string; runs: number; data: SchedulesView }>();
  const [listed, setListed] = useState({ scheduleId, runs: runsPage });
  // Another Schedule starts again from its newest runs.
  const runs = listed.scheduleId === scheduleId ? listed.runs : runsPage;
  const loadEarlier = useCallback(
    () => setListed({ scheduleId, runs: runs + runsPage }),
    [scheduleId, runs],
  );
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const key = `${scheduleId ?? ''} ${executionId ?? ''}`;
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let tag: string | null = null;
    async function load() {
      try {
        const query = new URLSearchParams();
        if (scheduleId) {
          query.set('scheduleId', scheduleId);
        }
        if (executionId) {
          query.set('executionId', executionId);
        }
        if (runs > runsPage) {
          query.set('runs', String(runs));
        }
        const response = await fetch(`/api/schedules?${query}`, {
          signal,
          cache: 'no-store',
          headers: tag ? { 'If-None-Match': tag } : undefined,
        });
        if (response.status !== 304) {
          if (!response.ok) {
            const problem: unknown = await response.json().catch(() => null);
            throw new Error(
              isExplanation(problem) ? problem.error : `The server returned ${response.status}.`,
            );
          }
          const data = decodeView(await response.json());
          if (signal.aborted) {
            return;
          }
          tag = response.headers.get('etag');
          setView({ key, runs, data });
        }
        if (!signal.aborted) {
          setError(undefined);
        }
      } catch (error_) {
        if (!signal.aborted) {
          setError(explanation(error_));
        }
      }
      if (!signal.aborted) {
        timer = window.setTimeout(() => void load(), 1500);
      }
    }
    void load();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [enabled, scheduleId, executionId, key, runs, revision, refresh]);
  return {
    /** The last view read, even for another selection, so the list never blanks. */
    data: view?.data,
    /** Whether `data` is for the current selection. */
    current: view?.key === key,
    error,
    refresh,
    /** Widens the run list by one page of earlier runs. */
    loadEarlier,
    /** Whether earlier runs asked for are still on their way. */
    loadingEarlier: view?.key === key && view.runs < runs,
  };
}

/** Sends one change to the owner's Schedules; rejects with the server's sentence. */
export async function changeSchedule(change: ScheduleChange) {
  const response = await fetch('/api/schedules', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      isExplanation(body) ? body.error : `The server returned ${response.status}. Try again.`,
    );
  }
  return decodeChanged(body);
}
