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
}
const nothingHidden: Hidden = { above: false, below: false, arguments: 0 };

const same = (one: Hidden, other: Hidden) =>
  one.above === other.above && one.below === other.below && one.arguments === other.arguments;

/**
 * A slip in a popover or a bottom sheet: `children` scroll, `foot` stays
 * pinned under them, and while something is out of view below, an action over
 * the foot says how much and scrolls to it.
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
    const values = [...view.querySelectorAll('.slip-arguments > dd')];
    const next = {
      above: view.scrollTop > 0,
      below,
      arguments: below
        ? values.filter((value) => value.getBoundingClientRect().bottom > bottom + 1).length
        : 0,
    };
    setHidden((before) => (same(before, next) ? before : next));
  }, []);

  useLayoutEffect(measure);
  useEffect(() => {
    const observer = new ResizeObserver(measure);
    for (const element of [area.current, content.current]) {
      if (element !== null) {
        observer.observe(element);
      }
    }
    return () => observer.disconnect();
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
    view.scrollTop += Math.min(oneView, starts === undefined ? oneView : starts - top - fade);
    measure();
  }

  return (
    <>
      <div
        ref={area}
        className="slip-scroll"
        data-above={hidden.above || undefined}
        tabIndex={-1}
        onScroll={measure}
      >
        <div ref={content}>{children}</div>
      </div>
      <div className="slip-foot" data-below={hidden.below || undefined}>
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
        {foot}
      </div>
    </>
  );
}
