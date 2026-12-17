import type { Exchange, ThreadSummary } from '@odin/core';
import { StateGlyph } from '../settings/glyphs.tsx';

export const activeState = (entry?: Pick<Exchange, 'status'>) =>
  entry?.status === 'thinking' || entry?.status === 'replying' ? entry.status : undefined;
export const needsOwner = (entry?: Exchange) =>
  entry?.status === 'waiting' ||
  entry?.status === 'stopped' ||
  entry?.status === 'failed' ||
  entry?.status === 'cut-off';
/**
 * The exchange whose state a row shows, or none when a report is the
 * Thread's newest entry: a report ends what an earlier Run asked of the
 * owner, as anything newer does.
 */
export const rowEntry = (row: Pick<ThreadSummary, 'latest' | 'report'>) =>
  row.report === undefined ? row.latest : undefined;
export function clock(iso: string) {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
const daysAgo = (iso: string) => (day(new Date()) - day(new Date(iso))) / 86_400_000;
function dated(iso: string, days: number) {
  return new Date(iso).toLocaleDateString(
    'en-GB',
    days < 7 ? { weekday: 'short' } : { day: 'numeric', month: 'short' },
  );
}
export function activity(iso: string) {
  const days = daysAgo(iso);
  if (days <= 0) {
    return clock(iso);
  }
  return days === 1 ? 'Yesterday' : dated(iso, days);
}
export const settledGroups = ['Today', 'Yesterday', 'Earlier this week', 'Older'] as const;
// The Settled view's group for a settled time, and the time its row shows.
export function settledGroup(iso: string): (typeof settledGroups)[number] {
  const days = daysAgo(iso);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'Earlier this week' : 'Older';
}
export function settledTime(iso: string) {
  const days = daysAgo(iso);
  return days <= 1 ? clock(iso) : dated(iso, days);
}
/**
 * How long the owner kept a Run waiting, in milliseconds, between its
 * `startedAt` and `end`: the union of its Approvals' waits, from each request
 * to its answer, or to the Run's end for one it never answered. Approvals
 * answered during the same wait overlap, and count once. A restart moves
 * `startedAt` to when the Run continued, so a wait before it does not count.
 */
function waitedMs(entry: Exchange, end: number) {
  const start = Date.parse(entry.startedAt);
  const waits = (entry.approvals ?? [])
    .map(({ requestedAt, answeredAt }) => [
      Math.max(Date.parse(requestedAt), start),
      Math.min(answeredAt === undefined ? end : Date.parse(answeredAt), end),
    ])
    .toSorted(([a = 0], [b = 0]) => a - b);
  let total = 0;
  let reached = -Infinity;
  for (const [from = 0, to = 0] of waits) {
    total += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return total;
}
/**
 * How long a Run has worked: an ended Run from its start to its end, less the
 * time it waited for the owner; a running Run from its start, or from the
 * answer that last continued it.
 */
export function duration(entry: Exchange) {
  const end = entry.endedAt ? Date.parse(entry.endedAt) : Date.now();
  const lastAnswer = Math.max(
    0,
    ...(entry.approvals ?? []).map(({ answeredAt }) =>
      answeredAt === undefined ? 0 : Date.parse(answeredAt),
    ),
  );
  const worked = entry.endedAt
    ? end - Date.parse(entry.startedAt) - waitedMs(entry, end)
    : end - Math.max(Date.parse(entry.startedAt), lastAnswer);
  const seconds = Math.max(0, Math.floor(worked / 1000));
  if (seconds < 60) {
    return seconds + 's';
  }
  if (seconds < 3600) {
    return Math.floor(seconds / 60) + 'm';
  }
  return Math.floor(seconds / 3600) + 'h';
}
export function outcome(entry: Exchange) {
  switch (entry.status) {
    case 'failed':
      return 'Reply failed';
    case 'cut-off':
      return 'Reply cut off';
    case 'stopped':
      return 'Reply stopped';
    case 'thinking':
      return 'Thinking, ' + duration(entry);
    case 'replying':
      return 'Replying, ' + duration(entry);
    case 'waiting':
      return 'Needs your approval';
    default:
      return 'Replied';
  }
}
export function Glyph({ entry }: { readonly entry: Pick<Exchange, 'status'> }) {
  if (entry.status === 'waiting') {
    return <StateGlyph list="waiting.approval" />;
  }
  const state = activeState(entry);
  if (state) {
    return (
      <span aria-hidden="true" className={'dots ' + state}>
        <i />
        <i />
        <i />
      </span>
    );
  }
  return (
    <svg
      className="outcome"
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      {entry.status === 'cut-off' ? (
        <path d="M2 4v5h5M2 9a8 8 0 1 1 2 7M2 2l16 16" />
      ) : (
        <circle cx="10" cy="10" r="8" />
      )}
      {entry.status === 'failed' && <path d="M10 6v5m0 3v.1" />}
      {entry.status === 'completed' && <path d="m6 10 2.8 2.8 5-5.5" />}
      {entry.status === 'stopped' && (
        <rect x="7.5" y="7.5" width="5" height="5" fill="currentColor" />
      )}
    </svg>
  );
}
/** The open Thread's status line. `phrase` is the one picked for the live state. */
export function Status({
  entry,
  phrase,
  settledAt,
  reportedAt,
}: {
  readonly entry?: Exchange;
  readonly phrase?: string;
  readonly settledAt?: string | null;
  /** When a Schedule's report, the Thread's newest entry, arrived; a live Run comes first. */
  readonly reportedAt?: string;
}) {
  if (settledAt) {
    return <span className="status">Settled at {clock(settledAt)}</span>;
  }
  if (reportedAt !== undefined && !activeState(entry) && entry?.status !== 'waiting') {
    return <span className="status">Last report at {clock(reportedAt)}</span>;
  }
  if (!entry) {
    return <span className="status" />;
  }
  const live = activeState(entry);
  const time = clock(entry.endedAt ?? entry.startedAt);
  return (
    <span className="status" data-needs={needsOwner(entry)}>
      {entry.status !== 'completed' && <Glyph entry={entry} />}
      {live
        ? (phrase ?? (live === 'thinking' ? 'Thinking…' : 'Replying…'))
        : entry.status === 'completed'
          ? 'Last reply at ' + time
          : entry.status === 'waiting'
            ? (phrase ?? 'Waiting for you')
            : 'Last ' + outcome(entry).toLowerCase() + ' at ' + time}
    </span>
  );
}
