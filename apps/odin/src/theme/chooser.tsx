import { Link } from '@tanstack/react-router';
import { Back } from '../components/settings/glyphs.tsx';
import { Note } from '../components/settings/section-page.tsx';
import { Highlight } from './highlight.tsx';
import { Button } from '@ui-sdk/react/button';
import type { Ref } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Reply } from '../components/chat/transcript.tsx';
import type { PageIdentity } from '../server/agent-identity.ts';
import { applyTheme, highlightCheck, palettes, themeNames } from './palette.ts';
import type { Preference, Theme } from './palette.ts';
import './chooser.css';

const example = {
  inputId: 'sample',
  attachments: [],
  runId: 'sample',
  liveOutput: 'sample',
  status: 'completed' as const,
  startedAt: '2026-01-01T09:00:00Z',
  endedAt: '2026-01-01T09:00:08Z',
  text: 'Where should we start?',
  replies: [
    'Start at the fish market, then walk along the water to Bryggen.\n\n- Take the funicular before eleven.',
  ],
  toolCalls: [],
};

interface Props {
  readonly destination: Ref<HTMLElement>;
  readonly identity: PageIdentity | undefined;
  readonly thread?: string;
  readonly temporary: boolean;
  readonly saved: Preference | null;
  readonly save: (theme: Theme, highlight?: string) => void;
}
export function ThemeChooser({ destination, identity, saved, save, thread, temporary }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [theme, choose] = useState<Theme>(saved?.theme ?? 'Fjord');
  const [drafts, setDrafts] = useState<Partial<Record<Theme, { value: string; preview: string }>>>(
    {},
  );
  const [confirmed, setConfirmed] = useState(false);
  const original = palettes[theme].highlight;
  const current = saved?.highlights[theme] ?? original;
  const value = drafts[theme]?.value ?? current;
  const preview = drafts[theme]?.preview ?? current;
  const check = highlightCheck(palettes[theme], value);
  const switching = theme !== saved?.theme;
  const dirty = switching || value.toUpperCase() !== current;
  useLayoutEffect(() => {
    applyTheme({ theme, highlights: { [theme]: preview } });
    return () => applyTheme(saved ?? undefined);
  }, [theme, preview, saved]);

  function edit(next: string) {
    setConfirmed(false);
    const readable = highlightCheck(palettes[theme], next)?.valid;
    setDrafts({
      ...drafts,
      [theme]: { value: next, preview: readable ? next.toUpperCase() : preview },
    });
  }
  function commit() {
    if (!check?.valid) {
      return;
    }
    save(theme, preview === current ? undefined : preview);
    setDrafts({ ...drafts, [theme]: undefined });
    setConfirmed(true);
    input.current?.focus();
  }
  function discard() {
    setDrafts({});
    choose(saved?.theme ?? 'Fjord');
    input.current?.focus();
    setConfirmed(false);
  }
  return (
    <main className="chat chooser" ref={destination} tabIndex={-1}>
      <div className="theme-list">
        {saved && (
          <Link className="back-link" to="/chat" search={{ thread, settings: 'index' }}>
            <Back /> Settings
          </Link>
        )}
        <h1>{saved ? 'Theme' : 'Choose a theme'}</h1>
        <p className="section-line">
          {saved ? 'Changes apply in this browser.' : 'You can change it later in Settings.'}
        </p>
        {themeNames.map((name) => {
          const p = palettes[name];
          return (
            <Button
              key={name}
              className="theme-row"
              aria-label={name + ' ' + p.mode}
              aria-pressed={name === theme}
              onClick={() => {
                choose(name);
                setConfirmed(false);
              }}
            >
              <span className="stripes" aria-hidden="true">
                <span style={{ background: p.column }} />
                <span style={{ background: p.pill }} />
                <span
                  style={{
                    background: drafts[name]?.preview ?? saved?.highlights[name] ?? p.highlight,
                  }}
                />
              </span>
              <span>
                {name}
                <small>{p.mode}</small>
              </span>
              {name === theme && (
                <svg
                  className="theme-check"
                  aria-hidden="true"
                  width="22"
                  height="22"
                  viewBox="0 0 22 22"
                >
                  <path
                    d="m6 11 3 3 7-7"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </Button>
          );
        })}
      </div>
      <div className="theme-sample">
        <div className="exchange">
          <p className="owner">{example.text}</p>
          <Reply
            identity={identity ?? { name: 'Agent', initial: 'A', avatarUrl: undefined }}
            entry={example}
          />
        </div>
      </div>
      <div className="theme-controls">
        {saved && (
          <Highlight
            input={input}
            theme={theme}
            value={value}
            preview={preview}
            check={check}
            canReset={current !== original && value.toUpperCase() !== original}
            edit={edit}
          />
        )}
        {dirty && (
          <div className="save-bar">
            <Button className="solid save" disabled={!check?.valid} onClick={commit}>
              {switching ? 'Use ' + theme : 'Save'}
            </Button>
            {saved && (
              <Button className="text-action" onClick={discard}>
                Discard
              </Button>
            )}
          </div>
        )}
        {temporary ? (
          <Note kind="alert">
            This browser couldn’t save your theme. It applies until you reload.
          </Note>
        ) : (
          confirmed && <Note kind="done">Saved {theme} in this browser.</Note>
        )}
      </div>
    </main>
  );
}
