import { Button } from '@ui-sdk/react/button';
import { Field } from '@ui-sdk/react/field';
import { Textarea } from '@ui-sdk/react/textarea';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent, ReactNode, RefObject } from 'react';
import { maxAttachments } from '@odin/core/attachments';
import { PaperClip, Tray } from './attachments.tsx';
import { readPicked } from './draft-attachments.ts';
import { TopicIcon } from './topic-icon.tsx';
import type { DraftAttachment, Refusal } from './draft-attachments.ts';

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
// A sentence that starts with a file's name sets the name in mono.
export function Notice({ text, name }: Refusal) {
  const named = name && text.startsWith(name);
  return (
    <p role="alert" className="notice">
      <span aria-hidden="true">!</span>
      <span>
        {named && <span className="file-name">{name}</span>}
        {named ? text.slice(name.length) : text}
      </span>
    </p>
  );
}
const accept = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/*',
  ...'txt md log csv tsv json yaml yml toml xml html css js ts tsx jsx py go rs sh sql ini conf env'
    .split(' ')
    .map((extension) => '.' + extension),
].join(',');
type Attachments = ReadonlyArray<DraftAttachment>;

interface ComposerProps {
  readonly destination?: ReactNode;
  readonly preventSend?: boolean;
  readonly name: string;
  readonly draft: string;
  readonly onDraft: (value: string) => void;
  readonly draftKey?: string;
  readonly attachments: Attachments;
  readonly onAttachments: (update: (old: Attachments) => Attachments) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  /** The open Thread's Run: thinking, replying, or waiting for the owner's answer to a slip. */
  readonly active?: 'thinking' | 'replying' | 'waiting';
  readonly error?: string;
  readonly home?: boolean;
  /** The Thread is settled, so sending returns it to the list. */
  readonly returns?: boolean;
  readonly pending?: boolean;
  readonly field?: RefObject<HTMLTextAreaElement | null>;
}
export function Composer({
  destination,
  preventSend,
  name,
  draft,
  onDraft,
  draftKey,
  attachments,
  onAttachments,
  onSend,
  onStop,
  active,
  error,
  home,
  returns,
  pending,
  field,
}: ComposerProps) {
  const lock =
    active &&
    `${name} is ${active === 'waiting' ? 'waiting for your answer above' : active}. You can send when the reply finishes.`;
  const label = `Message ${name}${home ? ' to start a Thread' : ''}`;
  const disabled = !!preventSend || !!pending || (!draft.trim() && !attachments.length);
  const locked = !!active || !!pending;
  const own = useRef<HTMLTextAreaElement>(null);
  const textarea = field ?? own;
  const picker = useRef<HTMLInputElement>(null);
  const discs = useRef(new Map<string, HTMLButtonElement>());
  const [refusals, setRefusals] = useState<ReadonlyArray<Refusal>>([]);
  const [refusedFor, setRefusedFor] = useState(draftKey);
  if (refusedFor !== draftKey) {
    setRefusedFor(draftKey);
    setRefusals([]);
  }
  const focusAfter = useRef<{ readonly next?: string }>(undefined);
  useLayoutEffect(() => {
    const target = focusAfter.current;
    if (target) {
      focusAfter.current = undefined;
      (target.next ? discs.current.get(target.next) : textarea.current)?.focus();
    }
  });
  // Picks are read one after another, so a later pick counts the files an
  // earlier one added before React renders them, and keeps pick order.
  const held = useRef(attachments.length);
  useLayoutEffect(() => {
    held.current = attachments.length;
  }, [attachments]);
  const reading = useRef(Promise.resolve());
  function add(files: ReadonlyArray<File>) {
    if (locked || !files.length) {
      return;
    }
    setRefusals([]);
    reading.current = reading.current.then(async () => {
      const read = await readPicked({
        files,
        agentName: name,
        room: maxAttachments - held.current,
      });
      setRefusals(read.refusals);
      if (read.accepted.length) {
        held.current += read.accepted.length;
        onAttachments((old) => [...old, ...read.accepted]);
      }
    });
  }
  function remove(key: string) {
    const at = attachments.findIndex((attachment) => attachment.key === key);
    const neighbour = attachments[at + 1] ?? attachments[at - 1];
    setRefusals([]);
    onAttachments((old) => old.filter((attachment) => attachment.key !== key));
    focusAfter.current = { next: neighbour?.key };
  }
  function send() {
    setRefusals([]);
    onSend();
  }
  function pasted(event: ClipboardEvent) {
    const files = [...event.clipboardData.files];
    if (files.length) {
      event.preventDefault();
      add(files);
    }
  }
  function dropped(event: DragEvent) {
    const files = [...event.dataTransfer.files];
    if (files.length) {
      event.preventDefault();
      add(files);
    }
  }
  return (
    <div className="composer-wrap">
      {destination}
      {home && (draft || attachments.length > 0) && (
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
      {returns && (draft || attachments.length > 0) && (
        <p className="hint">
          <TopicIcon name="return" />
          Sending returns this Thread to Threads
        </p>
      )}
      {lock && draft && <p className="hint">{lock}</p>}
      <div
        className="composer"
        onDragOver={(event) => {
          if (!locked && event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
          }
        }}
        onDrop={dropped}
      >
        {attachments.length > 0 && (
          <Tray
            attachments={attachments}
            removable={!locked}
            onRemove={remove}
            disc={(key, element) => {
              if (element) {
                discs.current.set(key, element);
              } else {
                discs.current.delete(key);
              }
            }}
          />
        )}
        <div className="composer-row">
          <Button
            className="attach"
            aria-label="Attach files"
            disabled={locked}
            onClick={() => picker.current?.click()}
          >
            <PaperClip />
          </Button>
          <input
            ref={picker}
            type="file"
            multiple
            accept={accept}
            hidden
            onChange={(event) => {
              const files = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = '';
              add(files);
            }}
          />
          <Field>
            <Textarea
              ref={textarea}
              autoResize
              rows={1}
              aria-label={label}
              placeholder={lock ?? label}
              value={draft}
              onValueChange={onDraft}
              disabled={locked}
              onPaste={pasted}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (!disabled && !active) {
                    send();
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
              onClick={send}
            >
              <SendArrow />
            </Button>
          )}
        </div>
      </div>
      {error && <Notice text={error} />}
      {refusals.map((refusal) => (
        <Notice key={refusal.text} {...refusal} />
      ))}
    </div>
  );
}
