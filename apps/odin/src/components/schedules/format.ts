import { capitalized, describeRule } from '@odin/core/schedules/describe';
import type { ScheduleRule } from '@odin/core/schedules/rules';
import type {
  ExecutionView,
  ScheduleDraft,
  ScheduleView,
  SchedulesView,
} from '../../schedule-api.ts';
import { clock } from '../chat/status.tsx';

// Words and times for Schedules (DESIGN.md, "Schedules"): one place, so a
// Schedule, its runs and its reports read alike everywhere.

const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
const daysFrom = (iso: string, now = new Date()) =>
  Math.round((day(new Date(iso)) - day(now)) / 86_400_000);

/** When a next firing is, as a row shows it: a clock time today, a weekday this week, else a date. */
export function upcoming(iso: string): string {
  const days = daysFrom(iso);
  if (days <= 0) {
    return clock(iso);
  }
  return new Date(iso).toLocaleDateString(
    'en-GB',
    days < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'short' },
  );
}

/** The rule as a label: "Every hour", "Weekdays at 12:30". */
export const ruleLabel = (rule: ScheduleRule, zone = false) =>
  capitalized(describeRule(rule, { zone }));

/** The line under a Schedule's title: its rule and when it next runs. */
export function scheduleLine(schedule: ScheduleView): string {
  if (schedule.status === 'paused') {
    return 'Paused. Resume it from the menu.';
  }
  const rule = ruleLabel(schedule.definition.rule, schedule.definition.rule.kind !== 'interval');
  if (schedule.nextFiring === null) {
    return `${rule}. No further runs.`;
  }
  const days = daysFrom(schedule.nextFiring);
  const when =
    days <= 0
      ? `at ${clock(schedule.nextFiring)}`
      : `${upcoming(schedule.nextFiring)} at ${clock(schedule.nextFiring)}`;
  return `${rule}. Next run ${when}.`;
}

/** The glyph a Schedule's rule shows with: a clock for an interval, a calendar for a calendar or cron rule. */
export const ruleGlyph = (schedule: Pick<ScheduleView, 'status' | 'definition'>) =>
  schedule.status === 'paused'
    ? ('pause' as const)
    : schedule.definition.rule.kind === 'interval'
      ? ('clock' as const)
      : ('calendar' as const);

/** A tool's name for people: the title its Connection gives it, or its full name. */
export function toolTitle(catalog: SchedulesView['catalog'], name: string): string {
  return catalog.find((tool) => tool.name === name)?.title ?? name;
}

/** What a run's outcome is called, with the glyph it shows. */
export function runOutcome(run: ExecutionView) {
  if (run.state === 'waiting') {
    return { glyph: 'waiting' as const, label: 'Needs your approval' };
  }
  if (run.state === 'running') {
    return { glyph: 'running' as const, label: 'Running' };
  }
  switch (run.outcome) {
    case 'quiet':
      return { glyph: 'check' as const, label: 'Nothing to report' };
    case 'failed':
      return { glyph: 'failed' as const, label: 'Failed' };
    case 'unknown':
      return { glyph: 'failed' as const, label: 'Outcome unknown' };
    default:
      return run.finding
        ? { glyph: 'flag' as const, label: 'Finding' }
        : { glyph: 'check' as const, label: 'Reported' };
  }
}

/** A run's second line: when it posted, or why it has not. */
export function runPosting(run: ExecutionView): string {
  if (run.state === 'waiting') {
    return run.waitingSince
      ? `Waiting since ${clock(run.waitingSince)}`
      : 'Waiting for your answer';
  }
  if (run.state === 'running') {
    return `Started at ${clock(run.startedAt)}`;
  }
  if (run.outcome === 'quiet') {
    return 'No post';
  }
  return run.deliveredAt === null ? 'Waiting to post' : `Reported at ${clock(run.deliveredAt)}`;
}

/** How a run's report reached its Thread, for the run's page. */
export function delivery(run: ExecutionView): string {
  if (run.outcome === 'quiet') {
    return 'Not posted';
  }
  if (run.deliveredAt === null) {
    return run.state === 'ended' ? 'Waiting for the Thread' : 'Not yet';
  }
  const waited = Date.parse(run.deliveredAt) - Date.parse(run.endedAt ?? run.deliveredAt);
  const minutes = Math.round(waited / 60_000);
  return minutes < 1
    ? 'Posted at once'
    : `Waited ${minutes === 1 ? '1 minute' : `${minutes} minutes`} for the Thread`;
}

/** The heading a run sits under in Run history. */
export function runDay(iso: string): string {
  const days = daysFrom(iso);
  if (days === 0) {
    return 'Today';
  }
  if (days === -1) {
    return 'Yesterday';
  }
  return new Date(iso).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

/** What Access sums up as on the Schedule's form. */
export function accessSummary(draft: ScheduleDraft): string {
  const parts: Array<string> = [];
  if (draft.work.kind === 'action' && draft.approval !== null) {
    parts.push('one approved action');
  }
  if (
    draft.work.kind === 'agent' ||
    (draft.work.kind === 'action' && draft.work.report === 'agent')
  ) {
    const tools = draft.access.tools.length;
    if (tools > 0) {
      parts.push(tools === 1 ? 'one tool' : `${tools} tools`);
    }
    if (draft.access.history) {
      parts.push('Thread history');
    }
    if (draft.access.memory) {
      parts.push('shared memory');
    }
    if (draft.access.ownExecutions) {
      parts.push('previous runs');
    }
  }
  if (parts.length === 0) {
    return 'No access';
  }
  const text =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
  return capitalized(text);
}

/** The draft a saved Schedule edits from. */
export function draftOf(schedule: ScheduleView): ScheduleDraft {
  const { destination: _destination, ...definition } = schedule.definition;
  return {
    ...definition,
    approval: schedule.approval === null ? null : { version: schedule.approval.version },
  };
}

/** A new Schedule's draft: Agent work every hour, posting every result, with nothing granted. */
export function newDraft(now = Date.now()): ScheduleDraft {
  return {
    name: '',
    instructions: '',
    rule: { kind: 'interval', minutes: 60, from: new Date(now).toISOString() },
    work: { kind: 'agent' },
    reporting: 'every-result',
    maxActive: 1,
    missed: 'latest',
    access: { tools: [], history: false, memory: false, ownExecutions: false },
    approval: null,
  };
}

/** A run's outcome as one line, with when it posted: "Finding reported at 10:04". */
export function outcomeSentence(run: ExecutionView): string {
  const { label } = runOutcome(run);
  if (run.state !== 'ended' || run.deliveredAt === null) {
    return label;
  }
  const at = clock(run.deliveredAt);
  return label === 'Reported'
    ? `Reported at ${at}`
    : label === 'Finding'
      ? `Finding reported at ${at}`
      : `${label}. Reported at ${at}`;
}
