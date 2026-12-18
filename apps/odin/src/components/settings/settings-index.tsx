import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { sections } from './api.ts';
import type { AgentSettings, Section } from './api.ts';
import { Alert, Pen, Still } from './glyphs.tsx';
import { phrasesSummary } from '../../status-phrases.ts';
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

interface IndexProps {
  readonly theme?: string;
  readonly state: AgentSettingsState;
  readonly policy: PolicyState;
  /** The open section's row at desktop width, or none on a phone. */
  readonly open?: Section | 'policy';
  readonly thread?: string;
}

export function SettingsIndex({ state, policy, open, thread, theme }: IndexProps) {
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
      <div className="thread-row">
        <Link to="/chat" search={{ thread, settings: 'theme' }}>
          <span className="row-label">
            <span>Theme</span>
          </span>
          <span className="row-status">{theme ?? '…'}</span>
        </Link>
      </div>
    </nav>
  );
}
