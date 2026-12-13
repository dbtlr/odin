import { useLayoutEffect, useState } from 'react';
import { applyTheme, readPreference, storageKey } from './palette.ts';
import type { Preference } from './palette.ts';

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
  function save(preference: Preference) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(preference));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
    setSaved(preference);
  }
  return { saved, save, temporary };
}
