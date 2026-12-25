import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { sections } from './api.ts';
import type { AgentSettings, Section } from './api.ts';
import type { CallersState } from './callers/use-callers.ts';
import { Alert, CallerLamp, Pen, Still } from './glyphs.tsx';
import { phrasesSummary } from '../../status-phrases.ts';
import { Note } from './note.tsx';
import type { AgentSettingsState, SaveState } from './use-agent-settings.ts';
import type { PolicyState } from './policy/use-policy.ts';
import { policySummary, unreadableSummary } from './policy/words.ts';

export const sectionTitles = {
  identity: 'Identity',
  instructions: 'Instructions',
  model: 'Model',
  phrases: 'Status phrases',
} as const satisfies Record<Section, string>;

function summary(settings: AgentSettings, section: Section) {
  switch (section) {
    case 'identity':
      return settings.identity.name;
    case 'instructions':
      return settings.instructions.split('\n', 1)[0];
    case 'model':
      return `${settings.model.model} on ${settings.model.provider}`;
    case 'phrases':
      return phrasesSummary(settings.phrases);
  }
}

/** The words a refused save leaves in the index, naming the problem. */
export function refusedMarker(section: Section, save: SaveState & { kind: 'refused' }) {
  if (save.reason === 'stale') {
    return 'Not saved, changed elsewhere';
  }
  if (save.reason === 'unreachable') {
    return 'Not saved, server unreachable';
  }
  if (section === 'model') {
    return 'Not saved, model unavailable';
  }
  if (section === 'phrases') {
    return 'Not saved, phrase refused';
  }
  if (section === 'instructions') {
    return 'Not saved, instructions refused';
  }
  return `Not saved, ${save.field === 'image' ? 'image' : 'name'} refused`;
}

type Marker = { readonly glyph: ReactNode; readonly text: string };

function marker(
  section: Section,
  edited: boolean,
  save: SaveState | undefined,
): Marker | undefined {
  if (save?.kind === 'pending') {
    return { glyph: <Still />, text: section === 'model' ? 'Checking model…' : 'Saving…' };
  }
  if (!edited) {
    return undefined;
  }
  if (save?.kind === 'refused' && save.reason !== 'local') {
    return { glyph: <Alert />, text: refusedMarker(section, save) };
  }
  return { glyph: <Pen />, text: 'Edited, not saved' };
}

/**
 * The Policy row's marker. Work the owner left undone, a save in progress, a
 * refused save or an unsaved edit, outranks the lasting warning that a rule
 * can't be read.
 */
export function policyMarker({ view, draft, save }: PolicyState): Marker | undefined {
  if (save?.kind === 'pending') {
    return { glyph: <Still />, text: 'Saving…' };
  }
  if (draft && save?.kind === 'refused') {
    const text =
      save.reason === 'stale'
        ? 'Not saved, changed elsewhere'
        : save.reason === 'unreachable'
          ? 'Not saved, server unreachable'
          : 'Not saved, rule refused';
    return { glyph: <Alert />, text };
  }
  if (draft) {
    return { glyph: <Pen />, text: 'Edited, not saved' };
  }
  const unreadable = view && unreadableSummary(view);
  return unreadable === undefined ? undefined : { glyph: <Alert />, text: unreadable };
}

/**
 * The Callers row's marker. A waiting request outranks an unsaved edit,
 * because it expires; a save in progress or refused outranks both. What is
 * kept of a request that is gone, or of a Caller revoked since, does not count.
 */
export function callersMarker({ view, edits, saves }: CallersState): Marker | undefined {
  const paired = new Set(
    view?.callers.flatMap(({ name, status }) => (status === 'paired' ? [name] : [])),
  );
  const requests = new Set(view?.waiting.map(({ id }) => id));
  const standing = new Set(
    [...saves].flatMap(([key, { kind }]) => (paired.has(key) || requests.has(key) ? [kind] : [])),
  );
  if (standing.has('pending')) {
    return { glyph: <Still />, text: 'Saving…' };
  }
  if (standing.has('refused')) {
    return { glyph: <Alert />, text: 'Not saved, change refused' };
  }
  const waiting = view?.waiting.length ?? 0;
  if (waiting > 0) {
    return {
      glyph: <CallerLamp />,
      text: waiting === 1 ? '1 project wants to pair' : `${waiting} projects want to pair`,
    };
  }
  return [...edits.keys()].some((name) => paired.has(name))
    ? { glyph: <Pen />, text: 'Edited, not saved' }
    : undefined;
}

function callersSummary({ view }: CallersState): string {
  const paired = view?.callers.filter(({ status }) => status === 'paired').length;
  return paired === undefined ? '…' : paired === 0 ? 'None paired' : `${paired} paired`;
}

/** A row's second line: its marker, cut at its end when the column is narrow, or else its summary. */
function RowStatus({ mark, summary }: { readonly mark?: Marker; readonly summary: string }) {
  return mark ? (
    <span className="row-status marker">
      {mark.glyph}
      <span className="marker-text">{mark.text}</span>
    </span>
  ) : (
    <span className="row-status">
      <span className="summary">{summary}</span>
    </span>
  );
}

/** Logs this browser out at once: logging in again undoes it (DESIGN.md, "Login page"). */
function LogOut() {
  const [state, setState] = useState<'rest' | 'pending' | 'failed'>('rest');
  async function logOut() {
    setState('pending');
    const response = await fetch('/api/logout', { method: 'POST' }).catch(() => undefined);
    // A login that had already ended needs no logging out.
    if (response?.ok || response?.status === 401) {
      location.assign('/login');
    } else {
      setState('failed');
    }
  }
  return (
    <div className="thread-row">
      <Button className="log-out" disabled={state === 'pending'} onClick={() => void logOut()}>
        <span className="row-label">
          <span>Log out</span>
        </span>
      </Button>
      {state === 'failed' && <Note kind="alert">Could not log out. Try again.</Note>}
    </div>
  );
}

interface IndexProps {
  readonly theme?: string;
  readonly state: AgentSettingsState;
  readonly policy: PolicyState;
  readonly callers: CallersState;
  /** The open section's row at desktop width, or none on a phone. */
  readonly open?: Section | 'policy' | 'callers';
  readonly thread?: string;
  /** Whether the server has a login, so that there is one to end. */
  readonly login: boolean;
}

export function SettingsIndex(props: IndexProps) {
  const { state, policy, callers, open, thread, theme, login } = props;
  const { settings, drafts, saves } = state;
  return (
    <nav aria-label="Settings" className="settings-index">
      <h2 className="settings-title">Settings</h2>
      {sections.map((section) => {
        const mark = marker(section, drafts[section] !== undefined, saves[section]);
        return (
          <div key={section} className="thread-row" data-open={section === open}>
            <Link
              to="/chat"
              search={{ thread, settings: section }}
              aria-current={section === open ? 'page' : undefined}
            >
              <span className="row-label">
                <span>{sectionTitles[section]}</span>
              </span>
              <RowStatus mark={mark} summary={settings ? summary(settings, section) : '…'} />
            </Link>
          </div>
        );
      })}
      <div className="thread-row" data-open={open === 'policy'}>
        <Link
          to="/chat"
          search={{ thread, settings: 'policy' }}
          aria-current={open === 'policy' ? 'page' : undefined}
        >
          <span className="row-label">
            <span>Policy</span>
          </span>
          <RowStatus
            mark={policyMarker(policy)}
            summary={policy.view ? policySummary(policy.view) : '…'}
          />
        </Link>
      </div>
      <div className="thread-row" data-open={open === 'callers'}>
        <Link
          to="/chat"
          search={{ thread, settings: 'callers' }}
          aria-current={open === 'callers' ? 'page' : undefined}
        >
          <span className="row-label">
            <span>Callers</span>
          </span>
          <RowStatus mark={callersMarker(callers)} summary={callersSummary(callers)} />
        </Link>
      </div>
      <div className="thread-row">
        <Link to="/chat" search={{ thread, settings: 'theme' }}>
          <span className="row-label">
            <span>Theme</span>
          </span>
          <span className="row-status">{theme ?? '…'}</span>
        </Link>
      </div>
      {login && <LogOut />}
    </nav>
  );
}
