import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchModels, fetchSettings, saveSection, savedValue } from './api.ts';
import type { AgentSettings, Section, SectionValues } from './api.ts';
import { phraseKeys, phraseProblem } from '../../status-phrases.ts';

/** An unsaved edit, with the revision it was made against so a stale save is refused. */
export interface Draft<S extends Section = Section> {
  readonly value: SectionValues[S];
  readonly revision: string;
}
type Drafts = { readonly [S in Section]?: Draft<S> };

export type SaveState =
  | { readonly kind: 'pending' }
  | { readonly kind: 'saved'; readonly at: string }
  | {
      readonly kind: 'refused';
      readonly reason: 'stale' | 'refused' | 'unreachable' | 'local';
      readonly error: string;
      readonly field?: string;
    };

export type ModelList =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly models: ReadonlyArray<string> }
  | { readonly kind: 'failed'; readonly error: string };

const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A problem Save would refuse before reaching the server. */
export function localProblem<S extends Section>(
  section: S,
  value: SectionValues[S],
): { readonly field: string; readonly error: string } | undefined {
  const values = { [section]: value } as Partial<SectionValues>;
  if (values.identity) {
    if (!values.identity.name.trim()) {
      return { field: 'name', error: 'Give the Agent a name to save.' };
    }
    if (!hex.test(values.identity.color.trim())) {
      return {
        field: 'color',
        error: 'Use # and then three or six hex digits, such as #3B32C4.',
      };
    }
  }
  if (values.instructions !== undefined && !values.instructions.trim()) {
    return { field: 'instructions', error: 'Write instructions to save.' };
  }
  if (values.model && !values.model.model) {
    return { field: 'model', error: 'Choose a model to save.' };
  }
  if (values.phrases) {
    const phrases = values.phrases;
    const long = phraseKeys.find((key) => phrases[key].some((phrase) => phraseProblem(phrase)));
    if (long) {
      return { field: long, error: 'Shorten the long phrase to save.' };
    }
  }
  return undefined;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The Agent's settings, the drafts of each section, and their saves. It lives
 * as long as the chat page, so drafts survive navigation and go on reload.
 */
export function useAgentSettings() {
  const [settings, setSettings] = useState<AgentSettings>();
  const [loadError, setLoadError] = useState<string>();
  const [drafts, setDrafts] = useState<Drafts>({});
  const [saves, setSaves] = useState<{ readonly [S in Section]?: SaveState }>({});
  const [models, setModels] = useState<ReadonlyMap<string, ModelList>>(new Map());
  const [generation, setGeneration] = useState(0);
  const reading = useRef<FileReader | null>(null);
  const [readingImage, setReadingImage] = useState(false);
  useEffect(() => () => reading.current?.abort(), []);
  const saved = useRef(new Map<Section, string>());
  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const before = new Map(saved.current);

    fetchSettings(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) {
          // Keep local saves newer than this read, but refresh the other sections on Discard.
          const changed = [...saved.current].filter(
            ([key, revision]) => before.get(key) !== revision,
          );
          setSettings((latest) => {
            if (!latest) {
              return next;
            }
            const merged = { ...next, revisions: { ...next.revisions } };
            for (const [key] of changed) {
              Object.assign(merged, { [key]: latest[key] });
              merged.revisions[key] = latest.revisions[key];
            }
            return merged;
          });
          setLoadError(undefined);
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(
            error instanceof Error && error.message.startsWith('The server')
              ? error.message
              : 'Could not load the settings. Check the connection and try again.',
          );
        }
      },
    );
    return () => controller.abort();
  }, [generation]);

  const setSave = (section: Section, state: SaveState | undefined) =>
    setSaves((old) => ({ ...old, [section]: state }));

  function edit<S extends Section>(section: S, value: SectionValues[S]) {
    if (!settings) {
      return;
    }
    setDrafts((old) => {
      const revision = old[section]?.revision ?? settings.revisions[section];
      const unchanged =
        same(value, savedValue(settings, section)) && revision === settings.revisions[section];
      return { ...old, [section]: unchanged ? undefined : { value, revision } };
    });
    setSave(section, undefined);
  }

  function refuse(section: Section, field: string, error: string) {
    setSave(section, { kind: 'refused', reason: 'local', field, error });
  }

  // Reading an image can outlast a keystroke or a switch to another section.
  function chooseImage(file: File) {
    if (!settings) {
      return;
    }
    reading.current?.abort();
    const reader = new FileReader();
    reading.current = reader;
    setReadingImage(true);
    reader.onload = () => {
      if (reading.current !== reader) {
        return;
      }
      const image = String(reader.result);
      setDrafts((old) => {
        const base = old.identity ?? {
          revision: settings.revisions.identity,
          value: savedValue(settings, 'identity'),
        };
        return { ...old, identity: { ...base, value: { ...base.value, image } } };
      });
      setSave('identity', undefined);
      reading.current = null;
      setReadingImage(false);
    };
    reader.onerror = () => {
      if (reading.current !== reader) {
        return;
      }
      reading.current = null;
      setReadingImage(false);
      refuse('identity', 'image', 'Could not read this image. Choose another file.');
    };
    reader.readAsDataURL(file);
  }

  function discard(section: Section) {
    if (section === 'identity') {
      reading.current?.abort();
      reading.current = null;
      setReadingImage(false);
    }
    setDrafts((old) => ({ ...old, [section]: undefined }));
    setSave(section, undefined);
    reload();
  }

  async function save<S extends Section>(section: S) {
    const draft = drafts[section];
    if (
      !draft ||
      saves[section]?.kind === 'pending' ||
      (section === 'identity' && reading.current)
    ) {
      return;
    }
    const problem = localProblem(section, draft.value);
    if (problem) {
      refuse(section, problem.field, problem.error);
      return;
    }
    setSave(section, { kind: 'pending' });
    const outcome = await saveSection(section, draft.revision, draft.value);
    if (outcome.kind === 'saved') {
      saved.current.set(section, outcome.settings.revisions[section]);
      // Other sections may have committed while this response was in transit.
      const next = outcome.settings;
      setSettings((old) =>
        old
          ? {
              ...old,
              [section]: next[section],
              revisions: { ...old.revisions, [section]: next.revisions[section] },
            }
          : next,
      );
      setLoadError(undefined);
      setDrafts((old) => ({ ...old, [section]: undefined }));
      setSave(section, {
        kind: 'saved',
        at:
          section === 'model'
            ? (outcome.settings.model.checkedAt ?? new Date().toISOString())
            : new Date().toISOString(),
      });
      return;
    }
    const field = outcome.kind === 'refused' ? outcome.field : undefined;
    setSave(
      section,
      field === undefined
        ? { kind: 'refused', reason: outcome.kind, error: outcome.error }
        : { kind: 'refused', reason: outcome.kind, error: outcome.error, field },
    );
  }

  const loadModels = useCallback(async (provider: string) => {
    // A refresh keeps the last list on show until the new one arrives.
    setModels((old) =>
      old.get(provider)?.kind === 'ready' ? old : new Map(old).set(provider, { kind: 'loading' }),
    );
    let list: ModelList;
    try {
      list = { kind: 'ready', models: await fetchModels(provider) };
    } catch (error) {
      list = {
        kind: 'failed',
        error: error instanceof Error ? error.message : 'The provider did not answer.',
      };
    }
    setModels((old) => new Map(old).set(provider, list));
  }, []);

  return {
    settings,
    loadError,
    drafts,
    saves,
    models,
    chooseImage,
    readingImage,
    reload,
    edit,
    refuse,
    discard,
    save,
    loadModels,
  };
}
export type AgentSettingsState = ReturnType<typeof useAgentSettings>;

/** The value a section's editor shows: its draft, or else the saved value. */
export function shownValue<S extends Section>(
  state: AgentSettingsState,
  settings: AgentSettings,
  section: S,
): SectionValues[S] {
  const draft = state.drafts[section];
  return draft ? draft.value : savedValue(settings, section);
}
