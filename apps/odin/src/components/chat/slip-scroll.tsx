import { Button } from '@ui-sdk/react/button';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

/** The fade at an edge that content has scrolled past, in pixels: DESIGN.md, "Complete arguments". */
const fade = 24;

interface Hidden {
  readonly above: boolean;
  readonly below: boolean;
  /** The arguments not fully in view below. */
  readonly arguments: number;
  /** Whether the whole slip scrolls too, in a window too short to pin the foot. */
  readonly foot: boolean;
  /** Whether the whole slip has scrolled down from its top. */
  readonly heading: boolean;
}
const nothingHidden: Hidden = {
  above: false,
  below: false,
  arguments: 0,
  foot: false,
  heading: false,
};

const same = (one: Hidden, other: Hidden) =>
  one.above === other.above &&
  one.below === other.below &&
  one.arguments === other.arguments &&
  one.foot === other.foot &&
  one.heading === other.heading;

/**
 * A slip in a popover or a bottom sheet: `children` scroll, `foot` stays
 * pinned under them, and while something is out of view below, an action over
 * the foot says how much and scrolls to it. In a window too short for that,
 * `children` and the action keep a least height and the whole slip scrolls.
 */
export function PinnedSlip({
  children,
  foot,
}: {
  readonly children: ReactNode;
  readonly foot: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const cue = useRef<HTMLDivElement>(null);
  const cueFocused = useRef(false);
  const [hidden, setHidden] = useState(nothingHidden);

  const measure = useCallback(() => {
    const view = area.current;
    if (view === null) {
      return;
    }
    // The cue takes room from the view. Counting that room as view keeps it
    // from showing for content that would fit without it.
    const room = cue.current?.offsetHeight ?? 0;
    const left = view.scrollHeight - view.scrollTop - view.clientHeight - room;
    const below = left > 1;
    const { bottom } = view.getBoundingClientRect();
    const slip = view.closest('.slip');
    const values = [...view.querySelectorAll('.slip-arguments > dd')];
    const next = {
      above: view.scrollTop > 0,
      below,
      arguments: below
        ? values.filter((value) => value.getBoundingClientRect().bottom > bottom + 1).length
        : 0,
      foot: slip !== null && slip.scrollHeight > slip.clientHeight,
      heading: slip !== null && slip.scrollTop > 0,
    };
    setHidden((before) => (same(before, next) ? before : next));
  }, []);

  useLayoutEffect(measure);
  useEffect(() => {
    const observer = new ResizeObserver(measure);
    for (const element of [area.current, content.current, area.current?.closest('.slip')]) {
      if (element) {
        observer.observe(element);
      }
    }
    const slip = area.current?.closest('.slip');
    slip?.addEventListener('scroll', measure);
    return () => {
      observer.disconnect();
      slip?.removeEventListener('scroll', measure);
    };
  }, [measure]);

  // The cue goes at the end. When it held focus, focus stays with the
  // arguments, never on a button that answers.
  useLayoutEffect(() => {
    if (!hidden.below && cueFocused.current) {
      cueFocused.current = false;
      area.current?.focus({ preventScroll: true });
    }
  }, [hidden.below]);

  function scrollOn() {
    const view = area.current;
    if (view === null) {
      return;
    }
    const { top, bottom } = view.getBoundingClientRect();
    const starts = [...view.querySelectorAll('.slip-arguments > dt')]
      .map((name) => name.getBoundingClientRect().top)
      .find((start) => start >= bottom - fade);
    const oneView = view.clientHeight - 2 * fade;
    // When the whole slip scrolls, the view can be partly out of sight.
    view.scrollIntoView({ block: 'nearest' });
    view.scrollTop += Math.min(oneView, starts === undefined ? oneView : starts - top - fade);
    measure();
  }

  return (
    <>
      <div className="slip-view">
        <div
          ref={area}
          className="slip-scroll"
          data-above={hidden.above || undefined}
          data-foot={hidden.foot || undefined}
          // Once the slip has scrolled, a drag down here scrolls it back up. The
          // sheet would take it as a dismissal, which it is only at the top.
          data-drawer-no-drag={hidden.heading || undefined}
          tabIndex={-1}
          onScroll={measure}
        >
          <div ref={content}>{children}</div>
        </div>
        {hidden.below && (
          <div ref={cue} className="slip-below">
            <Button
              onClick={scrollOn}
              onFocus={() => {
                cueFocused.current = true;
              }}
              onBlur={() => {
                cueFocused.current = false;
              }}
            >
              {hidden.arguments === 0
                ? 'More below'
                : `${hidden.arguments} more ${hidden.arguments === 1 ? 'argument' : 'arguments'} below`}
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
                <path
                  d="M8 2.5v11M3.5 9 8 13.5 12.5 9"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </Button>
          </div>
        )}
      </div>
      <div className="slip-foot">{foot}</div>
    </>
  );
}
