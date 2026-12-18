import { use, useEffect } from 'react';
import type { ComponentType } from 'react';

// The Settings section pages, the Policy page and the Schedule pages open in
// the Thread's region only when the owner asks for one, so they load on demand
// and keep them, and the form components only they use, out of the chat's
// first load.

/**
 * A component whose code loads on demand. Unlike React.lazy, once its code has
 * loaded it renders at once, so a page whose code was preloaded never suspends;
 * hydrating a link straight to one depends on that (see client.tsx).
 */
function onDemand<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<ComponentType<P>> | undefined;
  const preload = () =>
    (loading ??= load().then(
      (component) => (loaded = component),
      (error: unknown) => {
        // A failed fetch is tried again by the next render or preload.
        loading = undefined;
        throw error;
      },
    ));
  function OnDemand(props: P) {
    const Component = loaded ?? use(preload());
    // Component is one module's export, set once and never replaced, so its state is never reset.
    // oxlint-disable-next-line react/static-components
    return <Component {...props} />;
  }
  return Object.assign(OnDemand, { preload });
}

export const PolicyPage = onDemand(() =>
  import('./settings/policy/policy-page.tsx').then((module) => module.PolicyPage),
);
export const SectionPage = onDemand(() =>
  import('./settings/section-page.tsx').then((module) => module.SectionPage),
);
export const ScheduleRegion = onDemand(() =>
  import('./schedules/schedule-region.tsx').then((module) => module.ScheduleRegion),
);

/** Loads every on-demand page's code. */
export async function loadPages(): Promise<void> {
  await Promise.all([PolicyPage.preload(), SectionPage.preload(), ScheduleRegion.preload()]);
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
