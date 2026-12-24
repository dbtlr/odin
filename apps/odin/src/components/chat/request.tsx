import type { TranscriptEntry } from '@odin/core';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Chevron } from './chevron.tsx';
import { clock } from './status.tsx';
import { TopicIcon } from './topic-icon.tsx';

/**
 * A Caller's Request where the owner's message would be (DESIGN.md, "Inputs
 * from a Schedule, a Caller or a Trigger"): a fold that says who asked and
 * when, open while it is the newest Input. Its text came from outside Odin,
 * so it is plain text, and nothing in it is a link.
 */
export function RequestFold({
  entry,
  caller,
  newest,
}: {
  readonly entry: TranscriptEntry;
  readonly caller: string;
  readonly newest: boolean;
}) {
  return (
    <Collapsible
      key={newest ? 'newest' : 'past'}
      className="input-fold request-fold"
      defaultOpen={newest}
    >
      <CollapsibleTrigger className="fold">
        <span className="kind">
          <TopicIcon name="incoming" />
        </span>
        <span className="fold-sentence">
          <bdi className="fold-source">{caller}</bdi>{' '}
          <span className="fold-when">asked at {clock(entry.askedAt ?? entry.startedAt)}</span>
        </span>
        <Chevron />
      </CollapsibleTrigger>
      <CollapsiblePanel className="details">
        <p className="request-text">{entry.text}</p>
        <p className="source-line">
          <bdi>{caller}</bdi>, a Caller
        </p>
      </CollapsiblePanel>
    </Collapsible>
  );
}
