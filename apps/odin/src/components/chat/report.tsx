import type { TranscriptReport } from '@odin/core';
import { capitalized, describeRule } from '@odin/core/schedules/describe';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import type { PageIdentity } from '../../server/agent-identity.ts';
import { AgentAvatar } from '../agent-avatar.tsx';
import { Chevron } from './chevron.tsx';
import { clock } from './status.tsx';
import { TopicIcon } from './topic-icon.tsx';
import { Prose } from './transcript.tsx';

/**
 * A Schedule's delivered report in a Thread (DESIGN.md, "Reports"): the
 * Schedule's fold, which says when the work ran and opens to its source line
 * and when the report arrived, then the report. A direct report is the
 * tool's own text, plain and with no byline, because no model wrote it. The
 * Agent's report keeps its byline and prose.
 */
export function ReportEntry({
  report,
  identity,
}: {
  readonly report: TranscriptReport;
  readonly identity: PageIdentity;
}) {
  const rule = report.rule && describeRule(report.rule, { zone: report.rule.kind !== 'interval' });
  return (
    <div className="exchange report-entry" data-author={report.author}>
      <Collapsible className="input-fold">
        <CollapsibleTrigger className="fold">
          <span className="kind">
            <TopicIcon name="calendar" />
          </span>
          <span className="fold-sentence">
            <span className="fold-source">{report.scheduleName}</span>{' '}
            <span className="fold-when">ran at {clock(report.ranAt)}</span>
          </span>
          <Chevron />
        </CollapsibleTrigger>
        <CollapsiblePanel className="details">
          <p className="source-line">
            {report.scheduleName}, a Schedule{rule ? ` for ${rule}` : ''}
          </p>
          <p className="source-line">
            {capitalized(report.author === 'agent' ? `${identity.name} reported` : 'reported')} at{' '}
            {clock(report.deliveredAt)}
          </p>
        </CollapsiblePanel>
      </Collapsible>
      {report.author === 'agent' ? (
        <div className="reply">
          <div className="byline">
            <AgentAvatar identity={identity} size={22} />
            {identity.name}
          </div>
          <Prose text={report.text} />
        </div>
      ) : (
        <p className="direct-report">{report.text}</p>
      )}
    </div>
  );
}
