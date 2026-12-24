import type { ToolCallLine, TranscriptEntry } from '@odin/core';
import type { ReactNode } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import type { PageIdentity } from '../../server/agent-identity.ts';
import { AgentAvatar } from '../agent-avatar.tsx';
import { SendArrow } from './composer.tsx';
import { ApprovalEntry } from './approval.tsx';
import type { AskedFor } from './approval.tsx';
import type { AnswerApproval } from './approval.tsx';
import { Chevron } from './chevron.tsx';
import { TopicIcon } from './topic-icon.tsx';
import { activeState, clock, duration, Glyph } from './status.tsx';

interface ReplyProps {
  readonly entry: TranscriptEntry;
  readonly identity: PageIdentity;
  readonly again?: () => void;
  readonly pending?: boolean;
  readonly liveText?: string;
  /** Answers one of the Run's Approvals. */
  readonly answer?: AnswerApproval;
  /** The Run's Principal, for an answered Approval's link to a new Policy rule. */
  readonly asked?: AskedFor;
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
          {call.change && <>: {call.change}</>}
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

/** One Compaction a Run committed: when, and the working brief it wrote. */
function CompactionEntry({ at, summary }: { readonly at: string; readonly summary: string }) {
  return (
    <li>
      Summarized earlier messages at {clock(at)}
      <div className="working-brief">
        <strong>Working brief</strong>
        <p>{summary}</p>
      </div>
    </li>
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
            <p>
              {identity.name} won’t try a third time.{' '}
              {entry.caller === undefined ? 'Send your message' : 'Run it'} again to get the reply.
            </p>
          </>
        ) : (
          <p>{entry.reason}</p>
        )}
        {entry.compactions && (
          <ol role="list">
            {entry.compactions.map(({ at, summary }, index) => (
              <CompactionEntry key={`brief-${index}`} at={at} summary={summary} />
            ))}
          </ol>
        )}
      </>
    );
  }
  const timeline = entry.toolCalls.map((call) => <ToolCall key={call.id} call={call} />);
  entry.compactions?.forEach(({ at, summary, afterTools }, index) => {
    timeline.splice(
      afterTools + index,
      0,
      <CompactionEntry key={`brief-${index}`} at={at} summary={summary} />,
    );
  });
  return (
    <ol role="list">
      {entry.restartedAt && <li>Server restarted at {clock(entry.restartedAt)}</li>}
      <li>
        {entry.restartedAt ? 'Continued' : 'Started'} at {clock(entry.startedAt)}
      </li>
      {timeline}
      <li>
        {stopped ? 'You stopped the reply' : 'Finished'} at {end}
      </li>
    </ol>
  );
}

/** The dots of a bulleted list are drawn, not markers, so its role says that it is a list. */
const proseParts: Components = {
  ul: ({ children }) => <ul role="list">{children}</ul>,
};

/** Markdown the Agent wrote, as the Thread shows it. */
export function Prose({ text, live }: { readonly text: string; readonly live?: boolean }) {
  return (
    <div className="prose" data-live={!!live}>
      <Markdown skipHtml disallowedElements={['img']} components={proseParts}>
        {text}
      </Markdown>
    </div>
  );
}

/**
 * What the Run said, with each Approval where the Run waited for it: after
 * the replies that came before it was asked. Approvals asked together stack in
 * call order. Only the text after the last of them can still be streaming.
 * One that Stop retired is not among them: it folds above the stopped reply.
 */
function said(
  entry: TranscriptEntry,
  name: string,
  answer: AnswerApproval | undefined,
  asked: AskedFor | undefined,
) {
  const approvals = (entry.approvals ?? []).filter(({ state }) => state !== 'retired');
  const parts: Array<ReactNode> = [];
  let from = 0;
  for (const at of new Set(approvals.map(({ afterReplies }) => afterReplies))) {
    const text = entry.replies.slice(from, at).join('\n\n');
    if (text) {
      parts.push(<Prose key={'said-' + at} text={text} />);
    }
    for (const approval of approvals.filter(({ afterReplies }) => afterReplies === at)) {
      parts.push(
        <ApprovalEntry
          key={approval.id}
          approval={approval}
          name={name}
          answer={answer}
          asked={asked}
        />,
      );
    }
    from = at;
  }
  return { parts, rest: entry.replies.slice(from).join('\n\n') };
}

export function Reply({ entry, identity, again, pending, liveText, answer, asked }: ReplyProps) {
  const active = liveText ? 'replying' : activeState(entry);
  const { caller } = entry;
  const retry = again && (
    <>
      {caller !== undefined && (
        <p className="again-note">
          Run again starts it as <bdi>{caller}</bdi>, not as you.
        </p>
      )}
      <Button
        className="outline-action retry"
        disabled={pending}
        data-agent-confirm={
          caller === undefined ? 'Send the message again' : 'Run the Request again'
        }
        onClick={again}
      >
        {caller === undefined ? <SendArrow /> : <TopicIcon name="incoming" />}
        {caller === undefined ? 'Send again' : 'Run again'}
      </Button>
    </>
  );
  if (entry.status === 'failed' || entry.status === 'cut-off') {
    const ended = entry.status;
    // A failed Run keeps no reply text, but the owner's answers stay on record.
    return (
      <>
        {entry.approvals?.map((approval) => (
          <ApprovalEntry
            key={approval.id}
            approval={approval}
            name={identity.name}
            answer={answer}
            ended={ended}
            asked={asked}
          />
        ))}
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
      </>
    );
  }
  const { parts, rest } = said(entry, identity.name, answer, asked);
  const text = active ? (liveText ?? '') : rest;
  const stopped = entry.status === 'stopped';
  // Slips that Stop retired unanswered fold above the stopped reply, in call order.
  const retired = entry.approvals?.filter(({ state }) => state === 'retired') ?? [];
  return (
    <>
      {retired.map((approval) => (
        <ApprovalEntry
          key={approval.id}
          approval={approval}
          name={identity.name}
          answer={answer}
          asked={asked}
        />
      ))}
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
        {parts}
        {(text || active === 'replying') && <Prose text={text} live={active === 'replying'} />}
        {stopped && retry}
      </div>
    </>
  );
}
