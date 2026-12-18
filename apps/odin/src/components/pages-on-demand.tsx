import { lazy, useEffect } from 'react';

// The Settings section pages, the Policy page and the Schedule pages open in
// the Thread's region only when the owner asks for one, so they load on demand
// and keep them, and the form components only they use, out of the chat's
// first load. A dynamic import fetches its module once, so a preload and a
// later render share one request.
const policyPage = () => import('./settings/policy/policy-page.tsx');
const sectionPage = () => import('./settings/section-page.tsx');
const scheduleRegion = () => import('./schedules/schedule-region.tsx');

export const PolicyPage = lazy(() =>
  policyPage().then((module) => ({ default: module.PolicyPage })),
);
export const SectionPage = lazy(() =>
  sectionPage().then((module) => ({ default: module.SectionPage })),
);
export const ScheduleRegion = lazy(() =>
  scheduleRegion().then((module) => ({ default: module.ScheduleRegion })),
);

/** Fetches every on-demand page's code. */
export async function loadPages(): Promise<void> {
  await Promise.all([policyPage(), sectionPage(), scheduleRegion()]);
}

// A failed preload is not an error: the page's own render fetches it again.
const ignore = () => {};

/** Fetches the on-demand pages once the browser is idle, so the first one the owner opens is ready. */
export function usePreloadPages() {
  useEffect(() => {
    const preload = () => {
      loadPages().catch(ignore);
    };
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(preload);
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(preload, 1000);
    return () => clearTimeout(id);
  }, []);
}
