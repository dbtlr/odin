import { useLayoutEffect, useState } from 'react';
import { applyTheme, palettes, readPreference, storageKey } from './palette.ts';
import type { Preference, Theme } from './palette.ts';

export function useTheme(editing: boolean) {
  // undefined keeps server output stable through hydration. null means first use.
  const [saved, setSaved] = useState<Preference | null>();
  const [temporary, setTemporary] = useState(false);
  useLayoutEffect(() => {
    function load() {
      setSaved(readPreference() ?? null);
      setTemporary(false);
    }
    load();
    function storage(e: StorageEvent) {
      if (e.key === storageKey || e.key === null) {
        load();
      }
    }
    window.addEventListener('storage', storage);
    return () => window.removeEventListener('storage', storage);
  }, []);
  useLayoutEffect(() => {
    if (!editing && saved) {
      applyTheme(saved);
    }
  }, [editing, saved]);
  function save(theme: Theme, highlight?: string) {
    function updated(base: Preference | null | undefined): Preference {
      const highlights = { ...base?.highlights };
      if (highlight === palettes[theme].highlight) {
        delete highlights[theme];
      } else if (highlight !== undefined) {
        highlights[theme] = highlight;
      }
      return { theme, highlights };
    }
    try {
      // A different tab may have committed before its storage event reaches us.
      const next = updated(readPreference() ?? saved);
      localStorage.setItem(storageKey, JSON.stringify(next));
      setSaved(next);
      setTemporary(false);
    } catch {
      setSaved(updated(saved));
      setTemporary(true);
    }
  }
  return { saved, save, temporary };
}
