import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import type { RefObject } from 'react';
import { Note } from '../components/settings/section-page.tsx';
import { palettes } from './palette.ts';
import type { Theme, highlightCheck } from './palette.ts';

interface Props {
  readonly input: RefObject<HTMLInputElement | null>;
  readonly theme: Theme;
  readonly value: string;
  readonly preview: string;
  readonly check: ReturnType<typeof highlightCheck>;
  readonly canReset: boolean;
  readonly edit: (value: string) => void;
}
export function Highlight({ input, theme, value, preview, check, canReset, edit }: Props) {
  return (
    <Field className="setting color" invalid={!check?.valid}>
      <div className="highlight-label">
        <FieldLabel>Highlight</FieldLabel>
        {canReset && (
          <Button
            className="text-action"
            onClick={() => {
              edit(palettes[theme].highlight);
              input.current?.focus();
            }}
          >
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" />
            </svg>
            Reset to default
          </Button>
        )}
      </div>
      <div className="color-box">
        <input
          type="color"
          aria-label="Pick a highlight"
          value={check ? value : preview}
          onChange={(e) => edit(e.currentTarget.value.toUpperCase())}
        />
        <Input
          ref={input}
          className="mono"
          value={value}
          onValueChange={edit}
          spellCheck={false}
          autoComplete="off"
        />
        {check && (
          <span className="ratio">
            {(Math.floor(check.ratio * 100) / 100).toFixed(2)}:1 contrast
          </span>
        )}
      </div>
      {check?.valid ? (
        <FieldDescription>Applies only to {theme} in this browser.</FieldDescription>
      ) : (
        <Note kind="alert">
          {check
            ? `Too little contrast for ${theme}. Choose a color with at least 4.5:1.`
            : 'Enter # followed by six hex digits.'}{' '}
          Your previous highlight is still in use.
        </Note>
      )}
    </Field>
  );
}
