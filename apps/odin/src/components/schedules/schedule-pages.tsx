import type { ExchangeApproval } from '@odin/core';
import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type {
  ExecutionDetail,
  ExecutionView,
  ScheduleView,
  SchedulesView,
} from '../../schedule-api.ts';
import { ApprovalFold, ApprovalSlip } from '../chat/approval.tsx';
import { Notice } from '../chat/composer.tsx';
import { clock, Glyph } from '../chat/status.tsx';
import { TopicIcon } from '../chat/topic-icon.tsx';
import { Prose } from '../chat/transcript.tsx';
import { answerApproval, explanation, stopReply } from '../chat/use-threads.ts';
import { Back, StateGlyph } from '../settings/glyphs.tsx';
import {
  delivery,
  outcomeSentence,
  ruleGlyph,
  runDay,
  runOutcome,
  runPosting,
  scheduleLine,
  toolTitle,
} from './format.ts';
import type { SchedulePlace } from './place.ts';
import { placeSearch } from './place.ts';
import { ScheduleMenu } from './schedule-menu.tsx';

/** What every Schedule page takes from the chat page. */
export interface PageContext {
  readonly data: SchedulesView;
  readonly thread?: string;
  readonly phone: boolean;
  /** The Agent's name. */
  readonly name: string;
  readonly refresh: () => void;
  readonly go: (place: SchedulePlace) => void;
}

/** A link within Schedules. */
export function PlaceLink({
  context,
  place,
  className,
  children,
}: {
  readonly context: PageContext;
  readonly place: SchedulePlace;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <Link className={className} to="/chat" search={placeSearch(context.thread, place)}>
      {children}
    </Link>
  );
}

/** The way back at the top of a page: "‹ {label}". */
export function BackTo({
  context,
  place,
  label,
}: {
  readonly context: PageContext;
  readonly place: SchedulePlace;
  readonly label: string;
}) {
  return (
    <PlaceLink context={context} place={place} className="text-action back-link">
      <Back />
      {label}
    </PlaceLink>
  );
}

/** A run's outcome glyph, in the 18px slot. */
function RunGlyph({ run }: { readonly run: ExecutionView }) {
  const { glyph } = runOutcome(run);
  switch (glyph) {
    case 'waiting':
      return <StateGlyph list="waiting.approval" />;
    case 'running':
      return <Glyph entry={{ status: 'thinking' }} />;
    case 'flag':
      return (
        <span className="outcome" aria-hidden="true">
          <TopicIcon name="flag" />
        </span>
      );
    case 'failed':
      return <Glyph entry={{ status: 'failed' }} />;
    default:
      return <Glyph entry={{ status: 'completed' }} />;
  }
}

/** One run as Recent runs and Run history list it: time, glyph, outcome and posting, and a chevron. */
function RunRow({
  context,
  schedule,
  run,
}: {
  readonly context: PageContext;
  readonly schedule: string;
  readonly run: ExecutionView;
}) {
  return (
    <li className="run-row">
      <PlaceLink context={context} place={{ schedule, page: 'run', run: run.id }}>
        <time dateTime={run.dueAt}>{clock(run.dueAt)}</time>
        <RunGlyph run={run} />
        <span className="run-label">
          <span>{runOutcome(run).label}</span>
          <small>{runPosting(run)}</small>
        </span>
        <TopicIcon name="chevron" />
      </PlaceLink>
    </li>
  );
}

/** The page header: the title, and the menu at its right. */
function Title({ children, menu }: { readonly children: ReactNode; readonly menu?: ReactNode }) {
  return (
    <div className="schedule-head">
      <h1>{children}</h1>
      {menu}
    </div>
  );
}

/** A Schedule's own page (DESIGN.md, "A Schedule's page"). */
export function ScheduleOverview({
  context,
  schedule,
  runs,
}: {
  readonly context: PageContext;
  readonly schedule: ScheduleView;
  readonly runs: ReadonlyArray<ExecutionView> | undefined;
}) {
  const { definition } = schedule;
  const { work } = definition;
  return (
    <div className="column settings-page schedule-page">
      {context.phone && <BackTo context={context} place={{}} label="Schedules" />}
      <Title
        menu={
          <ScheduleMenu
            schedule={schedule}
            phone={context.phone}
            changed={context.refresh}
            deleted={() => context.go({})}
          />
        }
      >
        {definition.name}
      </Title>
      <p className="section-line schedule-line">
        <TopicIcon name={ruleGlyph(schedule)} />
        {scheduleLine(schedule)}
      </p>
      <dl className="schedule-facts">
        {work.kind === 'action' && (
          <>
            <dt>Action</dt>
            <dd>{toolTitle(context.data.catalog, work.action.tool)}</dd>
          </>
        )}
        <dt>Destination</dt>
        <dd>
          <Link className="text-link" to="/chat" search={{ thread: definition.destination }}>
            {schedule.destinationTitle}
          </Link>
        </dd>
        <dt>Post</dt>
        <dd>
          {definition.reporting === 'every-result' ? 'Every result' : 'Findings and failures only'}
        </dd>
      </dl>
      <div className="schedule-actions">
        <PlaceLink
          context={context}
          place={{ schedule: schedule.id, page: 'edit' }}
          className="text-action"
        >
          <TopicIcon name="rename" />
          Edit Schedule
        </PlaceLink>
        <PlaceLink
          context={context}
          place={{ schedule: schedule.id, page: 'access' }}
          className="text-action"
        >
          <TopicIcon name="lock" />
          Access
        </PlaceLink>
      </div>
      <div className="runs-head">
        <h2>Recent runs</h2>
        {runs !== undefined && runs.length > 0 && (
          <PlaceLink
            context={context}
            place={{ schedule: schedule.id, page: 'history' }}
            className="text-action"
          >
            Full history
            <TopicIcon name="chevron" />
          </PlaceLink>
        )}
      </div>
      {runs === undefined ? (
        <p className="loading">Loading runs…</p>
      ) : runs.length === 0 ? (
        <p className="section-line">No runs yet.</p>
      ) : (
        <ol className="runs" role="list">
          {runs.slice(0, 3).map((run) => (
            <RunRow key={run.id} context={context} schedule={schedule.id} run={run} />
          ))}
        </ol>
      )}
    </div>
  );
}

/** How the history page reaches runs older than those it lists. */
export interface EarlierRuns {
  /** Whether the Schedule has runs older than those listed. */
  readonly more: boolean;
  /** Whether the older runs asked for are on their way. */
  readonly loading: boolean;
  readonly load: () => void;
}

/** Every run of a Schedule, newest first, under day headings, with older runs a quiet load away. */
export function RunHistory({
  context,
  schedule,
  runs,
  earlier,
}: {
  readonly context: PageContext;
  readonly schedule: ScheduleView;
  readonly runs: ReadonlyArray<ExecutionView> | undefined;
  readonly earlier: EarlierRuns;
}) {
  const days = new Map<string, Array<ExecutionView>>();
  for (const run of runs ?? []) {
    const heading = runDay(run.dueAt);
    days.set(heading, [...(days.get(heading) ?? []), run]);
  }
  return (
    <div className="column settings-page schedule-page">
      <BackTo
        context={context}
        place={{ schedule: schedule.id }}
        label={schedule.definition.name}
      />
      <Title>Run history</Title>
      <p className="section-line">
        Private to {schedule.definition.name}. These entries stay out of the Thread.
      </p>
      {runs === undefined && <p className="loading">Loading runs…</p>}
      {runs?.length === 0 && <p className="section-line runs-empty">No runs yet.</p>}
      {[...days].map(([heading, group]) => (
        <section key={heading} className="run-day">
          <h2>{heading}</h2>
          <ol className="runs" role="list">
            {group.map((run) => (
              <RunRow key={run.id} context={context} schedule={schedule.id} run={run} />
            ))}
          </ol>
        </section>
      ))}
      {earlier.more && (
        <div className="runs-earlier">
          <Button className="text-action" disabled={earlier.loading} onClick={earlier.load}>
            {earlier.loading ? 'Loading earlier runs…' : 'Load earlier runs'}
          </Button>
        </div>
      )}
    </div>
  );
}

/** One sentence of what ran in an execution. */
function executionSentence(run: ExecutionDetail, name: string): string {
  const { work } = run;
  if (run.state === 'waiting') {
    if (work.kind === 'agent') {
      return `${name} is waiting for your answer before it goes on.`;
    }
    if (work.report === 'agent' && run.toolCalls.some((call) => !call.fixed)) {
      const returned = run.toolCalls.some((call) => call.fixed && call.outcome === 'returned');
      return returned
        ? `The scheduler ran the action and ${name} is waiting for your answer about the next call.`
        : `${name} is waiting for your answer about a follow-up call.`;
    }
    return 'The scheduler is waiting for your answer before it runs the action. No model is involved.';
  }
  if (work.kind === 'agent') {
    return `${name} worked from the Schedule’s instructions.`;
  }
  const how = run.approved === null ? 'under your Policy' : 'as approved';
  return work.report === 'direct'
    ? `${run.approved === null ? 'The scheduler ran the action under your Policy' : `${name} ran the approved action directly`}. No model was called.`
    : `The scheduler ran the action ${how}, then ${name} read the result.`;
}

/** An execution's Approval in the slip's shape, so the run's page can show the same slip. */
function slipApproval(approval: ExecutionDetail['approvals'][number]): ExchangeApproval {
  return { ...approval, afterReplies: 0 };
}

/** One run of a Schedule in full (DESIGN.md, "A Schedule's page"). */
export function RunPage({
  context,
  schedule,
  run,
}: {
  readonly context: PageContext;
  readonly schedule: ScheduleView;
  readonly run: ExecutionDetail;
}) {
  // Stays true after a Stop that worked, until the page shows the run as ended.
  const [stopping, setStopping] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  async function stop() {
    setStopping(true);
    setRefusal(undefined);
    try {
      await stopReply(run.id, run.id);
    } catch (error) {
      setRefusal(explanation(error));
      setStopping(false);
    } finally {
      context.refresh();
    }
  }
  const fixed = run.toolCalls.find((call) => call.fixed);
  const { work } = run;
  const others = run.toolCalls.filter((call) => !call.fixed);
  return (
    <div className="column settings-page schedule-page">
      <BackTo
        context={context}
        place={{ schedule: schedule.id, page: 'history' }}
        label="Run history"
      />
      <Title>
        {schedule.definition.name} at {clock(run.dueAt)}
      </Title>
      <p className="section-line schedule-line run-outcome">
        <RunGlyph run={run} />
        {outcomeSentence(run)}
      </p>
      <dl className="schedule-facts">
        {work.kind === 'action' && (
          <>
            <dt>Action</dt>
            <dd>
              {toolTitle(context.data.catalog, work.action.tool)}
              {run.approved !== null && `, version ${run.approved.version}`}
            </dd>
          </>
        )}
        <dt>Started</dt>
        <dd className="tabular">{new Date(run.startedAt).toLocaleTimeString('en-GB')}</dd>
        <dt>Finished</dt>
        <dd className="tabular">
          {run.endedAt === null ? 'Not yet' : new Date(run.endedAt).toLocaleTimeString('en-GB')}
        </dd>
        <dt>Delivery</dt>
        <dd>{delivery(run)}</dd>
        <dt>Posted to</dt>
        <dd>
          <Link className="text-link" to="/chat" search={{ thread: run.destination }}>
            {run.destinationTitle}
          </Link>
        </dd>
      </dl>
      {run.approvals.map((approval) =>
        approval.state === 'waiting' ? (
          <div key={approval.id} className="run-approval">
            <ApprovalSlip
              approval={slipApproval(approval)}
              name={context.name}
              onAnswer={async (given) => {
                await answerApproval(run.id, approval.id, given);
                context.refresh();
              }}
            />
          </div>
        ) : (
          <div key={approval.id} className="run-approval">
            <ApprovalFold
              approval={slipApproval(approval)}
              name={context.name}
              asked={{ schedule: schedule.id }}
            />
          </div>
        ),
      )}
      {run.state !== 'ended' && (
        <Button className="outline-action run-stop" disabled={stopping} onClick={() => void stop()}>
          Stop this run
        </Button>
      )}
      {/* Outside the button's condition: a refused Stop can end the run, and its reason stays. */}
      {refusal && <Notice text={refusal} />}
      {fixed !== undefined && fixed.result !== null && (
        <section className="run-section">
          <h2>Tool result</h2>
          <p className="direct-report">{toolsOwnResult(run, fixed.id, fixed.result)}</p>
        </section>
      )}
      {run.report?.author === 'agent' && (
        <section className="run-section">
          <h2>{context.name}’s report</h2>
          <Prose text={run.report.text} />
        </section>
      )}
      {run.failure !== null && (
        <section className="run-section">
          <h2>Why it failed</h2>
          <p>{run.failure}</p>
        </section>
      )}
      <section className="run-section">
        <h2>Execution</h2>
        <p>{executionSentence(run, context.name)}</p>
        {others.length > 0 && (
          <ul className="run-calls" role="list">
            {others.map((call) => (
              <li key={call.id}>
                {call.outcome === 'returned'
                  ? 'Ran'
                  : call.outcome === 'refused'
                    ? 'Refused'
                    : 'Called'}{' '}
                <code>{call.name}</code>
                {call.outcome === 'failed' && ', which failed'}
                {call.outcome === 'cut-off' && ', cut off; its outcome is unknown'}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * A tool's result as its tool returned it. When the owner approved the call
 * of a Schedule whose Agent reads the result, the stored result leads with a
 * line for the model about the answer, which the run's Approval fold already
 * says. A direct result went to no model and has no such line, so it is shown
 * whole, even when its tool's own text starts the same way.
 */
function toolsOwnResult(run: ExecutionDetail, callId: string, result: string): string {
  const interpreted = run.work.kind === 'action' && run.work.report === 'agent';
  const approved = run.approvals.some(
    (approval) => approval.toolCallId === callId && approval.state === 'approved',
  );
  return interpreted && approved
    ? result.replace(/^The owner approved this tool call at [^\n]*\n/, '')
    : result;
}
