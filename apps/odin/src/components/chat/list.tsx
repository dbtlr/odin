import { TopicIcon } from './topic-icon.tsx';
import type { ThreadSummary, Topic } from '@odin/core';
import { MiddleCut } from './attachments.tsx';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { CallerLamp } from '../settings/glyphs.tsx';
import { AnswerAction } from './approval.tsx';
import type { ApprovalAnswer } from '@odin/core';
import {
  activity,
  activeState,
  Glyph,
  needsOwner,
  rowEntry,
  outcome,
  settledGroup,
  settledGroups,
  settledTime,
} from './status.tsx';

/** A pairing request that waits for the owner, as a row in Needs you. */
export interface PairingRow {
  readonly id: string;
  readonly name: string;
  readonly requestedAt: string;
}

function PairingRequestRow({
  request: { id, name, requestedAt },
  selected,
  review,
}: {
  readonly request: PairingRow;
  readonly selected?: string;
  readonly review: (id: string) => void;
}) {
  return (
    <div className="thread-row" data-pairing={id}>
      <Link to="/chat" search={{ thread: selected, settings: 'callers', pairing: id }}>
        <span className="row-label">
          <span>{name}</span>
          <time dateTime={requestedAt}>{activity(requestedAt)}</time>
        </span>
        <span className="row-status" data-action>
          <CallerLamp />
          Wants to pair
        </span>
      </Link>
      <Button className="row-action" aria-label={`Review ${name}`} onClick={() => review(id)}>
        <span>Review</span>
      </Button>
    </div>
  );
}

interface ListProps {
  readonly topics: ReadonlyArray<Topic>;
  readonly rows: ReadonlyArray<ThreadSummary>;
  readonly selected?: string;
  /** Pairing requests, which lead Needs you because they expire. */
  readonly pairing?: ReadonlyArray<PairingRow>;
  /** Opens the approval of a pairing request. */
  readonly review?: (id: string) => void;
  readonly retry: (row: ThreadSummary) => void;
  /** Answers an Approval from a row's Answer action. */
  readonly answer?: (
    row: ThreadSummary,
    approvalId: string,
    answer: ApprovalAnswer,
  ) => Promise<void>;
  /** The Agent's name, for an Approval's detail line; "the Agent" until it loads. */
  readonly name?: string;
  /** The phone layout, where Answer opens a bottom sheet instead of a popover. */
  readonly phone?: boolean;
  readonly busy: ReadonlySet<string>;
  readonly errors: ReadonlyMap<string, string>;
  /** Lists settled Threads by when they settled, as the Settled view does. */
  readonly settled?: boolean;
  /** Leads the list, inside its landmark. */
  readonly heading?: ReactNode;
  /** Shown under the heading when there are no rows. */
  readonly empty?: ReactNode;
}

function listGroup(row: ThreadSummary) {
  const entry = rowEntry(row);
  return needsOwner(entry)
    ? 'Needs you'
    : activeState(entry)
      ? 'Working'
      : row.pinned
        ? 'Pinned'
        : 'Earlier';
}
function grouped(rows: ReadonlyArray<ThreadSummary>, settled: boolean) {
  const groups = new Map<string, Array<ThreadSummary>>(
    (settled ? settledGroups : ['Needs you', 'Working', 'Pinned', 'Earlier']).map((title) => [
      title,
      [],
    ]),
  );
  const ordered = settled
    ? rows.toSorted((a, b) => (b.settledAt ?? '').localeCompare(a.settledAt ?? ''))
    : rows;
  for (const row of ordered) {
    groups.get(settled && row.settledAt ? settledGroup(row.settledAt) : listGroup(row))?.push(row);
  }
  return groups;
}

export function ThreadList({
  rows,
  topics,
  selected,
  pairing = [],
  review = () => {},
  retry,
  answer,
  name,
  phone = false,
  busy,
  errors,
  settled = false,
  heading,
  empty,
}: ListProps) {
  const groups = grouped(rows, settled);
  const working = !!groups.get('Working')?.length;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!working) {
      return;
    }
    const timer = window.setInterval(() => tick((t) => t + 1), 1000);
    return () => window.clearInterval(timer);
  }, [working]);
  if (!rows.length && !heading && !pairing.length) {
    return null;
  }
  return (
    <nav aria-label={settled ? 'Settled' : 'Threads'}>
      {heading}
      {!rows.length && empty}
      {[...groups].map(
        ([title, group]) =>
          (group.length > 0 || (title === 'Needs you' && pairing.length > 0)) && (
            <section key={title} className={title === 'Needs you' ? 'needs' : undefined}>
              <h2>{title}</h2>
              {title === 'Needs you' &&
                pairing.map((request) => (
                  <PairingRequestRow key={request.id} {...{ request, selected, review }} />
                ))}
              {group.map((row) => {
                const { threadId } = row;
                const latest = rowEntry(row);
                const topic = !settled && topics.find((t) => t.id === row.topicId);
                const action = !settled && needsOwner(latest);
                // A report is posted by a Schedule: its row says so, before the time.
                const reported = row.report !== undefined || latest === undefined;
                // The Caller whose Request is the latest Input. A row that needs the
                // owner names it, so they see who asked before they act.
                const caller = reported || settled ? undefined : latest.caller;
                const source = action ? caller : undefined;
                const error = settled ? undefined : errors.get(threadId);
                return (
                  <div
                    key={threadId}
                    className="thread-row"
                    data-thread={threadId}
                    data-open={threadId === selected}
                  >
                    <Link
                      to="/chat"
                      search={{ thread: threadId, settled: settled || undefined }}
                      aria-current={threadId === selected ? 'page' : undefined}
                    >
                      <span className="row-label">
                        {row.titleFromAttachment ? (
                          <MiddleCut name={row.title} />
                        ) : (
                          <span>{row.title}</span>
                        )}
                        {reported && !settled && (
                          <span className="row-kind" role="img" aria-label="from a Schedule">
                            <TopicIcon name="calendar" />
                          </span>
                        )}
                        {caller !== undefined && source === undefined && (
                          <span className="row-kind" role="img" aria-label="from a Caller">
                            <TopicIcon name="incoming" />
                          </span>
                        )}
                        {row.pinned && !settled && title !== 'Pinned' && (
                          <span className="active-pin" aria-label="Pinned">
                            <TopicIcon name="pin" />
                          </span>
                        )}
                        {settled && row.settledAt ? (
                          <time dateTime={row.settledAt}>{settledTime(row.settledAt)}</time>
                        ) : (
                          <time dateTime={row.activityAt}>{activity(row.activityAt)}</time>
                        )}
                      </span>
                      {source !== undefined && (
                        <span className="row-source">
                          <span className="row-kind" role="img" aria-label="from a Caller">
                            <TopicIcon name="incoming" />
                          </span>
                          <bdi>
                            <MiddleCut name={source} tail={10} />
                          </bdi>
                        </span>
                      )}
                      {(!error || !action) && (
                        <span className="row-status" data-action={action}>
                          <Glyph entry={latest ?? { status: 'completed' }} />
                          {latest ? outcome(latest) : 'Reported'}
                          {topic && <span className="row-topic">· {topic.name}</span>}
                        </span>
                      )}
                      {error && (
                        <span className="row-status" data-action={action} role="alert">
                          <Glyph entry={{ status: 'failed' }} />
                          {error}
                        </span>
                      )}
                    </Link>
                    {action && latest?.status === 'waiting' && answer && (
                      <AnswerAction
                        row={row}
                        name={name ?? 'the Agent'}
                        phone={phone}
                        answer={answer}
                      />
                    )}
                    {action && latest?.status !== 'waiting' && (
                      <Button
                        className="row-action"
                        aria-label={
                          source === undefined
                            ? 'Send again in ' + row.title
                            : `Run again as ${source} in ${row.title}`
                        }
                        data-agent-confirm={
                          source === undefined ? 'Send the message again' : 'Run the Request again'
                        }
                        disabled={busy.has(threadId)}
                        onClick={() => retry(row)}
                      >
                        <span>{source === undefined ? 'Send again' : 'Run again'}</span>
                      </Button>
                    )}
                  </div>
                );
              })}
            </section>
          ),
      )}
    </nav>
  );
}
