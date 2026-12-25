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
  // The latest fetch: it settles on the page, or on Unavailable when it failed.
  let attempt: Promise<ComponentType<P>> | undefined;
  let failed = false;
  function Unavailable() {
    // Leaving the page lets the next open fetch again, unless a preload already has.
    useEffect(
      () => () => {
        if (failed) {
          attempt = undefined;
        }
      },
      [],
    );
    return <Notice text="This page could not load. Check the connection, then open it again." />;
  }
  const start = () => {
    failed = false;
    const fetched: Promise<ComponentType<P>> = load()
      .catch(() => {
        failed = true;
        return Unavailable;
      })
      .then((component) => {
        // React reads these fields, so use() returns a settled fetch at once.
        void Object.assign(fetched, { status: 'fulfilled', value: component });
        return component;
      });
    return (attempt = fetched);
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
    // Called on every render: React reports a render that suspended here and then skipped it.
    const Component = use(attempt ?? start());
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

// The page over the chat when a login ends. Its code needs no login to load.
export const LoginPage = onDemand(() =>
  import('./login/login-page.tsx').then((module) => module.LoginPage),
);

/** Loads every on-demand page's code. */
export async function loadPages(): Promise<void> {
  await Promise.all([
    PolicyPage.preload(),
    CallersPage.preload(),
    SectionPage.preload(),
    ScheduleRegion.preload(),
    LoginPage.preload(),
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
