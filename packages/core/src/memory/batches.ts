// Cuts the notes of one consolidation into batches that each fit a Model call.

interface Note {
  readonly id: string;
  readonly when: string;
  readonly text: string;
}

/** Where the next batch starts. A part above 1 is inside a split note. */
export interface Position {
  readonly note: number;
  readonly offset: number;
  readonly part: number;
}

export const firstNote: Position = { note: 0, offset: 0, part: 1 };

/** The greatest count up to `max` that fits. Whatever fits, any smaller count
 * does too. Doubles first, so a large collection is not sized whole each time. */
function largest(max: number, fits: (count: number) => boolean): number {
  let low = 0;
  let probe = 1;
  while (probe <= max && fits(probe)) {
    low = probe;
    probe *= 2;
  }
  let high = Math.min(max, probe - 1);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

/** A length of `text` that does not end inside a surrogate pair. */
const wholeCharacters = (text: string, length: number) =>
  (text.codePointAt(length - 1) ?? 0) > 0xff_ff ? length - 1 : length;

/**
 * The source of the batch at `from`: the draft profile with as many whole notes
 * as fit. A note that fits no batch whole is sent in numbered parts. Returns
 * nothing when not even one character of the next note fits beside the draft.
 */
export function nextBatch({
  profile,
  notes,
  from,
  fits,
}: {
  readonly profile: string;
  readonly notes: ReadonlyArray<Note>;
  readonly from: Position;
  readonly fits: (source: string) => boolean;
}): { readonly source: string; readonly next: Position } | undefined {
  const sourceOf = (shown: ReadonlyArray<object>) => JSON.stringify({ profile, notes: shown });
  /** `head`, then the whole notes from `start` that fit after it. */
  const filled = (head: ReadonlyArray<object>, start: number) => {
    const shown = (count: number) => [...head, ...notes.slice(start, start + count)];
    const count = largest(notes.length - start, (n) => fits(sourceOf(shown(n))));
    return { source: sourceOf(shown(count)), next: { note: start + count, offset: 0, part: 1 } };
  };
  if (from.offset === 0) {
    const whole = filled([], from.note);
    if (whole.next.note > from.note) {
      return whole;
    }
  }
  const { text, ...note } = notes[from.note];
  const rest = text.slice(from.offset);
  const piece = (length: number, last: boolean) => ({
    ...note,
    part: from.part,
    last,
    text: rest.slice(0, length),
  });
  if (from.offset > 0 && fits(sourceOf([piece(rest.length, true)]))) {
    return filled([piece(rest.length, true)], from.note + 1);
  }
  const length = wholeCharacters(
    rest,
    largest(rest.length - 1, (n) => fits(sourceOf([piece(wholeCharacters(rest, n), false)]))),
  );
  if (length === 0) {
    return;
  }
  return {
    source: sourceOf([piece(length, false)]),
    next: { note: from.note, offset: from.offset + length, part: from.part + 1 },
  };
}
