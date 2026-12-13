import { Button } from '@ui-sdk/react/button';
import { Field } from '@ui-sdk/react/field';
import { Textarea } from '@ui-sdk/react/textarea';
import type { ReactNode, Ref } from 'react';

export function SendArrow() {
  return (
    <svg
      aria-hidden="true"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 20V4M5 11l7-7 7 7" />
    </svg>
  );
}
export function Notice({ text }: { readonly text: string }) {
  return (
    <p role="alert" className="notice">
      <span aria-hidden="true">!</span>
      {text}
    </p>
  );
}
interface ComposerProps {
  readonly destination?: ReactNode;
  readonly preventSend?: boolean;
  readonly name: string;
  readonly draft: string;
  readonly onDraft: (value: string) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly active?: 'thinking' | 'replying';
  readonly error?: string;
  readonly home?: boolean;
  readonly pending?: boolean;
  readonly field?: Ref<HTMLTextAreaElement>;
}
export function Composer({
  destination,
  preventSend,
  name,
  draft,
  onDraft,
  onSend,
  onStop,
  active,
  error,
  home,
  pending,
  field,
}: ComposerProps) {
  const lock = active && `${name} is ${active}. You can send when the reply finishes.`;
  const label = `Message ${name}${home ? ' to start a Thread' : ''}`;
  const disabled = !!preventSend || !!pending || !draft.trim();
  return (
    <div className="composer-wrap">
      {destination}
      {home && draft && (
        <p className="hint">
          <svg
            width="18"
            height="18"
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
          >
            <path d="M13 4H4v16h16v-9M11 11l8-8 3 3-8 8-5 2z" />
          </svg>
          Sending starts a new Thread
        </p>
      )}
      {lock && draft && <p className="hint">{lock}</p>}
      <div className="composer">
        <Field>
          <Textarea
            ref={field}
            autoResize
            rows={1}
            aria-label={label}
            placeholder={lock ?? label}
            value={draft}
            onValueChange={onDraft}
            disabled={!!active || pending}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!disabled && !active) {
                  onSend();
                }
              }
            }}
          />
        </Field>
        {active ? (
          <Button
            key="stop"
            className="solid stop"
            data-agent-confirm="Stop this reply"
            disabled={pending}
            onClick={onStop}
          >
            <span aria-hidden="true" />
            Stop
          </Button>
        ) : (
          <Button
            key="send"
            className="solid send"
            aria-label="Send"
            data-agent-confirm="Send the message"
            disabled={disabled}
            onClick={onSend}
          >
            <SendArrow />
          </Button>
        )}
      </div>
      {error && <Notice text={error} />}
    </div>
  );
}
