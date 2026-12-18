import { useCallback, useState } from 'react';
import type { Draft, Drafts } from './schedule-form.tsx';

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
