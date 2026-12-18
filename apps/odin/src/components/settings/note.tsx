import type { ReactNode } from 'react';
import { Alert, Check } from './glyphs.tsx';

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
