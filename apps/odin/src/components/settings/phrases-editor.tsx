import { Button } from '@ui-sdk/react/button';
import { Field } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { useState } from 'react';
import { savedValue } from './api.ts';
import type { AgentSettings } from './api.ts';
import { Alert, Pen, Remove, StateGlyph } from './glyphs.tsx';
import { phraseKeys, phraseLabels, phraseProblem, warnings } from '../../status-phrases.ts';
import type { PhraseKey, Phrases } from '../../status-phrases.ts';
import { shownValue } from './use-agent-settings.ts';
import type { AgentSettingsState } from './use-agent-settings.ts';

const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((phrase, index) => phrase === b[index]);

function Phrase({ list, text }: { readonly list: PhraseKey; readonly text: string }) {
  return (
    <span className="status" data-list={list}>
      <StateGlyph list={list} />
      <span>{text}</span>
    </span>
  );
}

function AtRest({ list, phrases }: { readonly list: PhraseKey; readonly phrases: Phrases }) {
  const usable = phrases[list].filter((phrase) => phrase.trim() !== '');
  if (usable.length > 0) {
    return (
      <ul className="phrases" role="list">
        {usable.map((phrase, position) => (
          <li key={`${position}-${phrase}`}>
            <Phrase list={list} text={phrase} />
          </li>
        ))}
      </ul>
    );
  }
  return !warnings(phrases).some((key) => key === list) ? (
    <p className="fallback">None, so it uses the general waiting phrases</p>
  ) : (
    <p className="fallback warning">
      <Alert />
      None, so it uses the built-in phrase
    </p>
  );
}

interface EditorProps {
  readonly state: AgentSettingsState;
  readonly settings: AgentSettings;
  readonly refusal: (field: string) => string | undefined;
}

/** The six status phrase lists, each at rest or open for editing. */
export function PhrasesEditor({ state, settings, refusal }: EditorProps) {
  const phrases = shownValue(state, settings, 'phrases');
  const saved = savedValue(settings, 'phrases');
  const [opened, setOpened] = useState<ReadonlySet<PhraseKey>>(new Set());
  const [focus, setFocus] = useState<{ readonly list: PhraseKey; readonly index: number }>();
  const change = (list: PhraseKey, next: ReadonlyArray<string>) =>
    state.edit('phrases', { ...phrases, [list]: next });
  return (
    <div className="phrase-lists">
      {phraseKeys.map((list) => {
        const editing = opened.has(list) || !same(phrases[list], saved[list]);
        const label = phraseLabels[list];
        const error = refusal(list);
        const shown = focus?.list === list ? phrases[list][focus.index] : phrases[list][0];
        return (
          <div key={list} className="phrase-list" role="group" aria-label={label}>
            <div className="phrase-head">
              <h2>{label}</h2>
              {!editing && (
                <Button
                  className="icon-button"
                  aria-label={`Edit ${label} phrases`}
                  onClick={() => setOpened((old) => new Set(old).add(list))}
                >
                  <Pen />
                </Button>
              )}
            </div>
            {!editing && <AtRest list={list} phrases={phrases} />}
            {editing && (
              <>
                {phrases[list].map((phrase, index) => {
                  const problem = phraseProblem(phrase);
                  return (
                    // Phrases can repeat, so a row is its position; the inputs are controlled.
                    <Field
                      key={index}
                      className="phrase-field"
                      invalid={problem ? true : undefined}
                    >
                      <span className="phrase-row">
                        <Input
                          aria-label={`${label} phrase ${index + 1}`}
                          value={phrase}
                          onFocus={() => setFocus({ list, index })}
                          onValueChange={(text) =>
                            change(
                              list,
                              phrases[list].map((old, at) => (at === index ? text : old)),
                            )
                          }
                        />
                        <Button
                          className="icon-button"
                          aria-label={`Remove phrase ${index + 1} from ${label}`}
                          onClick={() =>
                            change(
                              list,
                              phrases[list].filter((_, at) => at !== index),
                            )
                          }
                        >
                          <Remove />
                        </Button>
                      </span>
                      {problem && (
                        <p className="note" data-kind="alert">
                          <Alert />
                          <span>{problem}</span>
                        </p>
                      )}
                    </Field>
                  );
                })}
                <Button
                  className="text-action"
                  aria-label={`Add a ${label} phrase`}
                  onClick={() => {
                    setFocus({ list, index: phrases[list].length });
                    change(list, [...phrases[list], '']);
                  }}
                >
                  Add a phrase
                </Button>
                <div className="preview" data-testid="phrase-preview">
                  <span className="preview-label">Preview</span>
                  {shown?.trim() ? (
                    <Phrase list={list} text={shown} />
                  ) : (
                    <AtRest list={list} phrases={{ ...phrases, [list]: [] }} />
                  )}
                </div>
              </>
            )}
            {error && (
              <p className="note" data-kind="alert" role="alert">
                <Alert />
                <span>{error}</span>
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
