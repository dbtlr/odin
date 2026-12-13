import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { FileInput, FileInputTrigger } from '@ui-sdk/react/file-input';
import { Input } from '@ui-sdk/react/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { Textarea } from '@ui-sdk/react/textarea';
import { useEffect, useRef, useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { AgentAvatar } from '../agent-avatar.tsx';
import { clock } from '../chat/status.tsx';
import { avatarUrlOf, initialOf } from './api.ts';
import type { AgentSettings, Section } from './api.ts';
import { Alert, Back, Check, Progress } from './glyphs.tsx';
import { PhrasesEditor } from './phrases-editor.tsx';
import { sectionTitles } from './settings-index.tsx';
import { localProblem, shownValue } from './use-agent-settings.ts';
import type { AgentSettingsState, SaveState } from './use-agent-settings.ts';

/** A sentence under a field, led by its glyph. Refusals are alerts; other notes are status. */
export function Note({
  kind,
  children,
}: {
  readonly kind: 'alert' | 'done' | 'info';
  readonly children: ReactNode;
}) {
  return (
    <p className="note" data-kind={kind} role={kind === 'alert' ? 'alert' : 'status'}>
      {kind === 'alert' ? <Alert /> : <Check />}
      <span>{children}</span>
    </p>
  );
}

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const imageLimit = 1024 * 1024;

interface SectionProps {
  readonly state: AgentSettingsState;
  readonly settings: AgentSettings;
  /** The error under a field, when the last save was refused for it. */
  readonly refusal: (field: string | ReadonlyArray<string>) => string | undefined;
}

function IdentitySection({ state, settings, refusal }: SectionProps) {
  const value = shownValue(state, settings, 'identity');
  const color = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(value.color)
    ? value.color
    : settings.identity.color;
  const imageError = refusal('image');
  const nameError = refusal('name');
  const colorError = refusal('color');
  return (
    <>
      <div className="avatar-field">
        <span style={{ '--color-agent': color }} className="avatar-preview">
          <AgentAvatar
            identity={{
              name: value.name,
              initial: initialOf(value.name),
              color,
              avatarUrl: value.image ?? avatarUrlOf(settings),
            }}
            size={56}
          />
        </span>
        <FileInput
          accept={imageTypes}
          maxSize={imageLimit}
          onValueChange={(files) => {
            const [file] = files;
            if (file) {
              state.chooseImage(file);
            }
          }}
          onReject={() =>
            state.refuse('identity', 'image', 'Use a PNG, JPEG or WebP image up to 1 MiB.')
          }
        >
          <FileInputTrigger className="outline-action">Change image</FileInputTrigger>
        </FileInput>
      </div>
      {value.image && !imageError && <p className="hint-line">Preview until you save.</p>}
      {imageError && <Note kind="alert">{imageError}</Note>}
      <Field className="setting" invalid={nameError ? true : undefined}>
        <FieldLabel>Name</FieldLabel>
        <Input
          value={value.name}
          onValueChange={(name) => state.edit('identity', { ...value, name })}
        />
        <FieldDescription>
          Renaming {settings.identity.name} keeps all your Threads.
        </FieldDescription>
        {nameError && <Note kind="alert">{nameError}</Note>}
      </Field>
      <Field className="setting color" invalid={colorError ? true : undefined}>
        <FieldLabel>Identity color</FieldLabel>
        <span className="color-box">
          <span aria-hidden="true" className="swatch" style={{ background: color }} />
          <Input
            value={value.color}
            spellCheck={false}
            onValueChange={(next) => state.edit('identity', { ...value, color: next })}
          />
        </span>
        {colorError && <Note kind="alert">{colorError}</Note>}
      </Field>
    </>
  );
}

function InstructionsSection({ state, settings, refusal }: SectionProps) {
  const error = refusal('instructions');
  return (
    <Field className="setting wide" invalid={error ? true : undefined}>
      <FieldLabel>Instructions</FieldLabel>
      <Textarea
        autoResize
        rows={4}
        value={shownValue(state, settings, 'instructions')}
        onValueChange={(text) => state.edit('instructions', text)}
      />
      {error && <Note kind="alert">{error}</Note>}
    </Field>
  );
}

function ModelId({ id }: { readonly id: string }) {
  return <span className="model-id">{id}</span>;
}

function ModelSection({ state, settings, refusal }: SectionProps) {
  const value = shownValue(state, settings, 'model');
  const name = settings.identity.name;
  const live = settings.model;
  const list = state.models.get(value.provider);
  const { loadModels } = state;
  useEffect(() => {
    void loadModels(value.provider);
  }, [loadModels, value.provider]);
  const available = settings.providers.includes(live.provider);
  const providers = available ? settings.providers : [...settings.providers, live.provider];
  const listed = list?.kind === 'ready' ? list.models : [];
  const unlisted = list?.kind === 'ready' && value.model !== '' && !listed.includes(value.model);
  const models = value.model && !listed.includes(value.model) ? [...listed, value.model] : listed;
  const save = state.saves.model;
  const error = refusal(['model', 'provider']);
  const current = <ModelId id={live.model + '.'} />;
  let note: ReactNode;
  if (error) {
    const suffix = live.model + '.';
    note = (
      <Note kind="alert">
        {error.endsWith(suffix) ? (
          <>
            {error.slice(0, -suffix.length)}
            {current}
          </>
        ) : (
          error
        )}
      </Note>
    );
  } else if (!available) {
    note = (
      <Note kind="alert">
        {live.provider} is unavailable. Choose a configured provider and save a listed model before
        starting a new Run.
      </Note>
    );
  } else if (list?.kind === 'failed') {
    note = (
      <Note kind="alert">
        {list.error} {name} keeps using {current}
      </Note>
    );
  } else if (unlisted) {
    const retained = value.model === live.model && value.provider === live.provider;
    note = (
      <Note kind="alert">
        {value.provider} {retained ? 'no longer lists' : 'doesn’t list'}{' '}
        <ModelId id={value.model + '.'} /> Choose another. {name} still uses {current}
      </Note>
    );
  } else if (save?.kind === 'saved' && !state.drafts.model) {
    note = (
      <Note kind="done">
        Saved at {clock(save.at)}. {name} will use {current}
      </Note>
    );
  } else {
    note = (
      <Note kind="info">
        Using{' '}
        {value.provider === live.provider ? (
          current
        ) : (
          <>
            <ModelId id={live.model} /> on {live.provider}.
          </>
        )}
        {live.checkedAt ? ` Checked at ${clock(live.checkedAt)}.` : ''}
      </Note>
    );
  }
  return (
    <>
      <Field className="setting">
        <FieldLabel>Provider</FieldLabel>
        <Select
          items={[...providers]}
          value={value.provider}
          onValueChange={(provider) => {
            if (provider) {
              state.edit('model', { ...value, provider });
            }
          }}
        >
          <SelectTrigger className="select">
            <SelectValue />
            <Chevron />
          </SelectTrigger>
          <SelectContent className="menu">
            {providers.map((provider) => (
              <SelectItem key={provider} value={provider}>
                {provider}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field className="setting" invalid={error || unlisted ? true : undefined}>
        <FieldLabel>Model</FieldLabel>
        <Select
          items={[...models]}
          value={value.model === '' ? null : value.model}
          placeholder={list?.kind === 'loading' ? 'Loading models…' : 'Choose a model'}
          onValueChange={(model) => {
            if (model) {
              state.edit('model', { ...value, model });
            }
          }}
        >
          <SelectTrigger className="select mono">
            <SelectValue />
            <Chevron />
          </SelectTrigger>
          <SelectContent className="menu mono">
            {models.map((model) => (
              <SelectItem key={model} value={model}>
                {model}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {note}
      </Field>
    </>
  );
}

function Chevron() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" className="chevron">
      <path
        d="m3.5 6 4.5 4.5L12.5 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SaveBar({
  section,
  state,
  blocked,
}: {
  readonly section: Section;
  readonly state: AgentSettingsState;
  readonly blocked?: string;
}) {
  const save = state.saves[section];
  if (save?.kind === 'pending') {
    return (
      <div className="save-bar">
        <Button className="solid checking" disabled>
          <Progress />
          {section === 'model' ? 'Checking model…' : 'Saving…'}
        </Button>
      </div>
    );
  }
  if (!state.drafts[section]) {
    return null;
  }
  return (
    <div className="save-bar">
      <Button
        className="solid save"
        disabled={!!blocked || (section === 'identity' && state.readingImage)}
        data-agent-confirm={`Save ${sectionTitles[section]}`}
        onClick={() => void state.save(section)}
      >
        Save
      </Button>
      <Button className="text-action" onClick={() => state.discard(section)}>
        Discard
      </Button>
      {blocked && <span className="blocked">{blocked}</span>}
    </div>
  );
}

function lineFor(section: Section, name: string) {
  switch (section) {
    case 'identity':
      return `How ${name} appears in your Threads.`;
    case 'instructions':
      return `${name} reads these at the start of every Run.`;
    case 'model':
      return `Choose the model ${name} uses for the next Run.`;
    case 'phrases':
      return `What the status line says while ${name} thinks, replies or waits.`;
  }
}

function refusalFor(save: SaveState | undefined, edited: boolean) {
  return (field: string | ReadonlyArray<string>) => {
    if (save?.kind !== 'refused' || (!edited && save.reason !== 'local')) {
      return undefined;
    }
    const fields = typeof field === 'string' ? [field] : field;
    return save.field !== undefined && fields.includes(save.field) ? save.error : undefined;
  };
}

interface PageProps {
  readonly section: Section;
  readonly state: AgentSettingsState;
  readonly phone: boolean;
  readonly thread?: string;
}

/** One section of the Agent's settings, as a plain page in the reading column. */
export function SectionPage({ section, state, phone, thread }: PageProps) {
  const { settings, loadError } = state;
  const save = state.saves[section];
  const fields = useRef<HTMLFieldSetElement>(null);
  const pending = save?.kind === 'pending';
  const wasPending = useRef(false);
  useLayoutEffect(() => {
    if (wasPending.current && !pending && document.activeElement === document.body) {
      const controls = fields.current?.querySelectorAll<HTMLElement>(
        'input:not([type=hidden],[type=file]), textarea, button:not(:disabled)',
      );
      controls?.item(controls.length - 1)?.focus();
    }
    wasPending.current = pending;
  }, [pending]);
  const edited = state.drafts[section] !== undefined;
  const refusal = refusalFor(save, edited);
  const unplaced =
    save?.kind === 'refused' &&
    edited &&
    (save.field === undefined || (section !== 'phrases' && !refusal(fieldsOf(section))))
      ? save.error
      : undefined;
  const name = settings?.identity.name ?? 'the Agent';
  const props = settings && { state, settings, refusal };
  return (
    <div className="reading">
      <div className="column settings-page">
        {phone && (
          <Link className="text-action back-link" to="/chat" search={{ thread, settings: 'index' }}>
            <Back />
            Settings
          </Link>
        )}
        <h1>{sectionTitles[section]}</h1>
        <p className="section-line">{lineFor(section, name)}</p>
        {loadError && !settings && (
          <div className="load-error">
            <Note kind="alert">{loadError}</Note>
            <Button className="outline-action" onClick={state.reload}>
              Try again
            </Button>
          </div>
        )}
        {props && (
          <fieldset ref={fields} disabled={pending} className="fields">
            {section === 'identity' && <IdentitySection {...props} />}
            {section === 'instructions' && <InstructionsSection {...props} />}
            {section === 'model' && <ModelSection {...props} />}
            {section === 'phrases' && <PhrasesEditor {...props} />}
          </fieldset>
        )}
        {unplaced && <Note kind="alert">{unplaced}</Note>}
        {save?.kind === 'saved' && !edited && section !== 'model' && (
          <Note kind="done">Saved at {clock(save.at)}.</Note>
        )}
        {settings && (
          <SaveBar
            section={section}
            state={state}
            blocked={blockedPhrases(state, settings, section)}
          />
        )}
      </div>
    </div>
  );
}

function fieldsOf(section: Section): ReadonlyArray<string> {
  switch (section) {
    case 'identity':
      return ['name', 'color', 'image'];
    case 'instructions':
      return ['instructions'];
    case 'model':
      return ['model', 'provider'];
    case 'phrases':
      return [];
  }
}

function blockedPhrases(state: AgentSettingsState, settings: AgentSettings, section: Section) {
  return section === 'phrases'
    ? localProblem('phrases', shownValue(state, settings, 'phrases'))?.error
    : undefined;
}
