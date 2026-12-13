import { TopicIcon } from './topic-icon.tsx';
import type { Topic } from '@odin/core';
import type { AttachedSummary as ThreadSummary } from './attachment-rules.ts';
import { MiddleCut } from './attachments.tsx';
import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { activity, activeState, Glyph, needsOwner, outcome } from './status.tsx';

interface ListProps {
  readonly topics: ReadonlyArray<Topic>;
  readonly rows: ReadonlyArray<ThreadSummary>;
  readonly selected?: string;
  readonly retry: (row: ThreadSummary) => void;
  readonly busy: ReadonlySet<string>;
  readonly errors: ReadonlyMap<string, string>;
}

export function ThreadList({ rows, topics, selected, retry, busy, errors }: ListProps) {
  const groups = {
    'Needs you': [] as Array<ThreadSummary>,
    Working: [] as Array<ThreadSummary>,
    Pinned: [] as Array<ThreadSummary>,
    Earlier: [] as Array<ThreadSummary>,
  };
  for (const row of rows) {
    const key = needsOwner(row.latest)
      ? 'Needs you'
      : activeState(row.latest)
        ? 'Working'
        : row.pinned
          ? 'Pinned'
          : 'Earlier';
    groups[key].push(row);
  }
  const working = groups.Working.length > 0;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!working) {
      return;
    }
    const timer = window.setInterval(() => tick((t) => t + 1), 1000);
    return () => window.clearInterval(timer);
  }, [working]);
  if (!rows.length) {
    return null;
  }
  return (
    <nav aria-label="Threads">
      {Object.entries(groups).map(
        ([title, group]) =>
          group.length > 0 && (
            <section key={title} className={title === 'Needs you' ? 'needs' : undefined}>
              <h2>{title}</h2>
              {group.map((row) => {
                const { threadId, latest } = row;
                const topic = topics.find((t) => t.id === row.topicId);
                const action = needsOwner(latest);
                const error = errors.get(threadId);
                return (
                  <div key={threadId} className="thread-row" data-open={threadId === selected}>
                    <Link
                      to="/chat"
                      search={{ thread: threadId }}
                      aria-current={threadId === selected ? 'page' : undefined}
                    >
                      <span className="row-label">
                        {row.titleFromAttachment ? (
                          <MiddleCut name={row.title} />
                        ) : (
                          <span>{row.title}</span>
                        )}
                        {row.pinned && title !== 'Pinned' && (
                          <span className="active-pin" aria-label="Pinned">
                            <TopicIcon name="pin" />
                          </span>
                        )}
                        <time dateTime={row.activityAt}>{activity(row.activityAt)}</time>
                      </span>
                      {(!error || !action) && (
                        <span className="row-status" data-action={action}>
                          <Glyph entry={latest} />
                          {outcome(latest)}
                          {topic && <span className="row-topic">· {topic.name}</span>}
                        </span>
                      )}
                      {error && (
                        <span className="row-status" data-action={action} role="alert">
                          <Glyph entry={{ ...latest, status: 'failed' }} />
                          {error}
                        </span>
                      )}
                    </Link>
                    {action && (
                      <Button
                        className="row-action"
                        aria-label={'Send again in ' + row.title}
                        data-agent-confirm="Send the message again"
                        disabled={busy.has(threadId)}
                        onClick={() => retry(row)}
                      >
                        <span>Send again</span>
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
