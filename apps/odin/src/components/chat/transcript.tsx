import type { ToolCallLine, TranscriptEntry } from '@odin/core';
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

/** How long a tool ran: whole seconds or minutes, and "under 1s" for anything shorter. */
function toolTime(ms: number) {
  if (ms < 1000) {
    return 'under 1s';
  }
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm';
}

/** One tool call as a line of a reply's details: its name, when it ran, and how it ended. */
function ToolCall({ call }: { readonly call: ToolCallLine }) {
  const name = <code>{call.name}</code>;
  const at = clock(call.startedAt ?? call.endedAt ?? '');
  switch (call.outcome) {
    case 'returned':
      return (
        <li>
          Ran {name} at {at}
          {typeof call.durationMs === 'number' ? ` in ${toolTime(call.durationMs)}` : ''}
        </li>
      );
    case 'failed':
      return (
        <li>
          {name} failed at {at}
        </li>
      );
    case 'cut-off':
      return (
        <li>
          {name} was cut off at {at}; its outcome is unknown
        </li>
      );
    case 'not-run':
      return <li>{name} did not run</li>;
    default:
      return (
        <li>
          Running {name} since {at}
        </li>
      );
  }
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
      {entry.toolCalls.map((call) => (
        <ToolCall key={call.id} call={call} />
      ))}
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
          {/* The Approval slip is later work; until then the byline says the Run waits. */}
          {!active && entry.status === 'waiting' && (
            <span className="by-status">
              <Glyph entry={entry} />
              Waiting for you
            </span>
          )}
          {!active && entry.status !== 'waiting' && (
            <CollapsibleTrigger>
              {stopped ? 'Stopped by you after ' : 'Replied in '}
              {duration(entry)}
              {entry.restartedAt && !stopped ? ', after a restart' : ''}
              <Chevron />
            </CollapsibleTrigger>
          )}
        </div>
        {!active && entry.status !== 'waiting' && (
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
