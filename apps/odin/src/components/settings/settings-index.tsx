import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { sections } from './api.ts';
import type { AgentSettings, Section } from './api.ts';
import { Alert, Pen, Still } from './glyphs.tsx';
import { phrasesSummary } from '../../status-phrases.ts';
import type { AgentSettingsState, SaveState } from './use-agent-settings.ts';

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
    return 'Not saved, changed on another device';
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

function marker(
  section: Section,
  edited: boolean,
  save: SaveState | undefined,
): { readonly glyph: ReactNode; readonly text: string } | undefined {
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

interface IndexProps {
  readonly theme?: string;
  readonly state: AgentSettingsState;
  /** The open section's row at desktop width, or none on a phone. */
  readonly open?: Section;
  readonly thread?: string;
}

export function SettingsIndex({ state, open, thread, theme }: IndexProps) {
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
              {mark ? (
                <span className="row-status marker">
                  {mark.glyph}
                  {mark.text}
                </span>
              ) : (
                <span className="row-status">
                  <span className="summary">{settings ? summary(settings, section) : '…'}</span>
                </span>
              )}
            </Link>
          </div>
        );
      })}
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
