import type { ReactNode } from 'react';
import type { PhraseKey } from '../../status-phrases.ts';

function Icon({ size = 18, children }: { readonly size?: number; readonly children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const Pen = () => (
  <Icon>
    <path d="M3.5 16.5 4.3 13 13 4.3a1.6 1.6 0 0 1 2.3 0l.4.4a1.6 1.6 0 0 1 0 2.3L7 15.7z" />
  </Icon>
);
export const Alert = () => (
  <Icon>
    <circle cx="10" cy="10" r="8" />
    <path d="M10 6v5m0 3v.1" />
  </Icon>
);
export const Check = () => (
  <Icon>
    <circle cx="10" cy="10" r="8" />
    <path d="m6 10 2.8 2.8 5-5.5" />
  </Icon>
);
/** The index's still glyph while a save is checked: an hourglass. */
export const Still = () => (
  <Icon>
    <path d="M5.5 2.5h9M5.5 17.5h9M6.5 2.5c0 4 7 4 7 7.5s-7 3.5-7 7.5M13.5 2.5c0 4-7 4-7 7.5s7 3.5 7 7.5" />
  </Icon>
);
export const Progress = () => (
  <span className="progress">
    <Icon>
      <path d="M10 2.5a7.5 7.5 0 1 1-7.5 7.5" />
    </Icon>
  </span>
);
export const Eye = () => (
  <Icon size={20}>
    <path d="M2.2 10S5 4.8 10 4.8 17.8 10 17.8 10 15 15.2 10 15.2 2.2 10 2.2 10Z" />
    <circle cx="10" cy="10" r="2.4" />
  </Icon>
);
export const StruckEye = () => (
  <Icon size={20}>
    <path d="M2.2 10S5 4.8 10 4.8 17.8 10 17.8 10 15 15.2 10 15.2 2.2 10 2.2 10ZM4 16 16 4" />
  </Icon>
);
export const Remove = () => (
  <Icon>
    <path d="m5 5 10 10M15 5 5 15" />
  </Icon>
);
export const Gear = () => (
  <svg
    aria-hidden="true"
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);
export const Back = () => (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
    <path
      d="m10 3-5 5 5 5"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  </svg>
);

const kinds = {
  'waiting.approval': <path d="M6 1.7 10.3 6 6 10.3 1.7 6Z" />,
  'waiting.question': <path d="M4.3 4.6a1.8 1.8 0 1 1 2.3 1.7c-.4.2-.6.5-.6.9v.4M6 9.3v.1" />,
  'waiting.secret': (
    <>
      <circle cx="4.2" cy="6" r="1.8" />
      <path d="M6 6h4M8.6 6v1.6" />
    </>
  ),
} as const;

/** A kind's glyph on the lamp's disc. */
function Lamp({ children }: { readonly children: ReactNode }) {
  return (
    <span aria-hidden="true" className="lamp">
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </span>
  );
}

/** A Caller that waits for the owner: the incoming arrow, on the lamp. */
export const CallerLamp = () => (
  <Lamp>
    <path d="M9.6 2.4 3 9M3 4.6V9h4.4" />
  </Lamp>
);

/** The status line's glyph for a phrase list. The general waiting list has none. */
export function StateGlyph({ list }: { readonly list: PhraseKey }) {
  if (list === 'thinking' || list === 'replying') {
    return (
      <span aria-hidden="true" className={'dots ' + list}>
        <i />
        <i />
        <i />
      </span>
    );
  }
  if (list === 'waiting') {
    return null;
  }
  return <Lamp>{kinds[list]}</Lamp>;
}
