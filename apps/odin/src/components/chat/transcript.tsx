import type { TranscriptEntry } from '@odin/core';
import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import Markdown from 'react-markdown';
import type { PageIdentity } from '../../server/agent-identity.ts';
import { AgentAvatar } from '../agent-avatar.tsx';
import { SendArrow } from './composer.tsx';
import { activeState, clock, duration, Glyph } from './status.tsx';

interface ReplyProps {
  readonly entry: TranscriptEntry;
  readonly identity: PageIdentity;
  readonly again?: () => void;
  readonly pending?: boolean;
  readonly liveText?: string;
}
function Chevron() {
  return (
    <svg className="chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m3 6 5 5 5-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Details({
  entry,
  identity,
}: {
  readonly entry: TranscriptEntry;
  readonly identity: PageIdentity;
}) {
  const cut = entry.status === 'cut-off';
  const failed = entry.status === 'failed';
  const stopped = entry.status === 'stopped';
  const end = clock(entry.endedAt ?? entry.startedAt);
  if (failed || cut) {
    return (
      <>
        {cut ? (
          <>
            <p>
              First restart at {clock(entry.restartedAt ?? entry.startedAt)}. Second restart at{' '}
              {end}.
            </p>
            <p>{identity.name} won’t try a third time. Send your message again to get the reply.</p>
          </>
        ) : (
          <p>{entry.reason}</p>
        )}
      </>
    );
  }
  return (
    <ol>
      {entry.restartedAt && <li>Server restarted at {clock(entry.restartedAt)}</li>}
      <li>
        {entry.restartedAt ? 'Continued' : 'Started'} at {clock(entry.startedAt)}
      </li>
      <li>
        {stopped ? 'You stopped the reply' : 'Finished'} at {end}
      </li>
    </ol>
  );
}

export function Reply({ entry, identity, again, pending, liveText }: ReplyProps) {
  const active = liveText ? 'replying' : activeState(entry);
  const retry = again && (
    <Button
      className="outline-action retry"
      disabled={pending}
      data-agent-confirm="Send the message again"
      onClick={again}
    >
      <SendArrow />
      Send again
    </Button>
  );
  if (entry.status === 'failed' || entry.status === 'cut-off') {
    return (
      <Collapsible key={again ? 'latest' : 'past'} className="failure" defaultOpen={!!again}>
        <CollapsibleTrigger className="fold">
          <Glyph entry={entry} />
          {entry.status === 'failed' ? 'Reply failed' : 'Reply cut off by two restarts'} at{' '}
          {clock(entry.endedAt ?? entry.startedAt)}
          <Chevron />
        </CollapsibleTrigger>
        <CollapsiblePanel className="details">
          <Details entry={entry} identity={identity} />
          {retry}
        </CollapsiblePanel>
      </Collapsible>
    );
  }
  const text = active ? (liveText ?? '') : entry.replies.join('\n\n');
  const stopped = entry.status === 'stopped';
  return (
    <div className="reply">
      <Collapsible>
        <div className="byline">
          <AgentAvatar identity={identity} size={22} />
          {identity.name}
          {active === 'thinking' && (
            <span className="by-status">
              <Glyph entry={entry} />
              Thinking
            </span>
          )}
          {!active && (
            <CollapsibleTrigger>
              {stopped ? 'Stopped by you after ' : 'Replied in '}
              {duration(entry)}
              {entry.restartedAt && !stopped ? ', after a restart' : ''}
              <Chevron />
            </CollapsibleTrigger>
          )}
        </div>
        {!active && (
          <CollapsiblePanel className="details">
            <Details entry={entry} identity={identity} />
          </CollapsiblePanel>
        )}
      </Collapsible>
      {(text || active === 'replying') && (
        <div className="prose" data-live={active === 'replying'}>
          <Markdown skipHtml disallowedElements={['img']}>
            {text}
          </Markdown>
        </div>
      )}
      {stopped && retry}
    </div>
  );
}
