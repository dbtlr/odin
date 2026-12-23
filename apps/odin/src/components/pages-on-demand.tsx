import { use, useEffect } from 'react';
import type { ComponentType } from 'react';
import { Notice } from './chat/composer.tsx';

// The Settings section pages, the Policy, Callers and Schedule pages open in
// the Thread's region only when the owner asks for one, so they load on
// demand. That keeps them, and the form components only they use, out of the
// chat's first load.

/**
 * A component whose code loads on demand. Unlike React.lazy, once its code has
 * loaded it renders at once, so a page whose code was preloaded never suspends;
 * hydrating a link straight to one depends on that (see client.tsx).
 *
 * When the code fails to arrive, the page says so in place and the rest of the
 * chat stays as it was. The next preload, or opening the page again, fetches it
 * again; a render of the failure does not, so a failure never becomes a loop of
 * requests.
 */
export function onDemand<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  // The latest fetch: it settles on the page, or on Unavailable when it failed.
  let attempt: Promise<ComponentType<P>> | undefined;
  let failed = false;
  function Unavailable() {
    // Leaving the page lets the next open fetch again.
    useEffect(
      () => () => {
        attempt = undefined;
      },
      [],
    );
    return <Notice text="This page could not load. Check the connection, then open it again." />;
  }
  const start = () => {
    failed = false;
    return (attempt = load().then(
      (component) => (loaded = component),
      () => {
        failed = true;
        return Unavailable;
      },
    ));
  };
  /** Fetches the code unless it is loaded or on its way; a failed fetch is tried again. */
  const preload = async () => {
    const component = await (attempt !== undefined && !failed ? attempt : start());
    // A failure nobody saw leaves nothing behind, so opening the page fetches again.
    if (component === Unavailable) {
      attempt = undefined;
    }
    return component;
  };
  function OnDemand(props: P) {
    const Component = loaded ?? use(attempt ?? start());
    // Component is one module's export, set once and never replaced, so its state is never reset.
    // oxlint-disable-next-line react/static-components
    return <Component {...props} />;
  }
  return Object.assign(OnDemand, { preload });
}

export const PolicyPage = onDemand(() =>
  import('./settings/policy/policy-page.tsx').then((module) => module.PolicyPage),
);
export const CallersPage = onDemand(() =>
  import('./settings/callers/callers-page.tsx').then((module) => module.CallersPage),
);
export const SectionPage = onDemand(() =>
  import('./settings/section-page.tsx').then((module) => module.SectionPage),
);
export const ScheduleRegion = onDemand(() =>
  import('./schedules/schedule-region.tsx').then((module) => module.ScheduleRegion),
);

/** Loads every on-demand page's code. */
export async function loadPages(): Promise<void> {
  await Promise.all([
    PolicyPage.preload(),
    CallersPage.preload(),
    SectionPage.preload(),
    ScheduleRegion.preload(),
  ]);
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
