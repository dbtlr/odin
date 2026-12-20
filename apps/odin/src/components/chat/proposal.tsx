import type { ScheduleProposal } from '@odin/core/schedules/model';
import type { Schema } from 'effect';
import { ToolName } from '../schedules/tool-name.tsx';

/** Arguments as the slip shows them: compact JSON, whole. */
const argumentsText = (
  args: ScheduleProposal['added'] extends unknown ? Readonly<Record<string, Schema.Json>> : never,
) => JSON.stringify(args);

/**
 * What a Schedule's proposal grants, in its Approval slip (DESIGN.md, "A
 * proposal in the Thread"): the fixed action by its display name, its full
 * name, its version and its complete arguments; each granted tool by its
 * display name and full name, one to a line; history and
 * memory; then a line that says what stays off. Every value came from the
 * check's record of the call, so the owner approves exactly what runs.
 */
export function ProposalFacts({
  proposal,
  name,
}: {
  readonly proposal: ScheduleProposal;
  /** The Agent's name. */
  readonly name: string;
}) {
  const { scope, titles } = proposal;
  const action = scope.action;
  const agentWorks =
    scope.access.tools.length > 0 ||
    scope.access.history ||
    scope.access.memory ||
    scope.access.ownExecutions;
  // What stays off, said once: a direct action has no Agent, so it names every access.
  const off = [
    scope.access.tools.length === 0 && (agentWorks ? 'tools' : 'other tools'),
    !scope.access.history && (agentWorks ? 'Thread history' : 'earlier messages'),
    !scope.access.memory && 'shared memory',
    !scope.access.ownExecutions && 'past runs',
  ].filter((item): item is string => typeof item === 'string');
  const list =
    off.length <= 1 ? (off[0] ?? '') : `${off.slice(0, -1).join(', ')} or ${off.at(-1) ?? ''}`;
  const offLine =
    off.length === 0
      ? undefined
      : agentWorks
        ? `${name} won’t use ${list} for this Schedule.`
        : `No access to ${list}.`;
  return (
    <>
      <dl className="slip-facts">
        {action !== null && (
          <>
            <dt>Tool</dt>
            <dd>
              <bdi>{titles[action.tool] ?? action.tool}</bdi> <code>{action.tool}</code>
            </dd>
            {scope.approval !== null && (
              <>
                <dt>Version</dt>
                <dd>{scope.approval.version}</dd>
              </>
            )}
            <dt>Arguments</dt>
            <dd>
              <code>{argumentsText(action.arguments)}</code>
            </dd>
          </>
        )}
        {scope.access.tools.length > 0 && (
          <>
            <dt>Tools</dt>
            <dd>
              <ul className="slip-tools">
                {scope.access.tools.map((tool) => (
                  <li key={tool}>
                    <ToolName name={tool} title={titles[tool]} />
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {(scope.access.history || scope.access.ownExecutions) && (
          <>
            <dt>History</dt>
            <dd>
              {[
                scope.access.history ? 'Earlier messages in the destination Thread' : undefined,
                scope.access.ownExecutions ? `Previous ${proposal.name} runs only` : undefined,
              ]
                .filter(Boolean)
                .join('; ')}
            </dd>
          </>
        )}
        {scope.access.memory && (
          <>
            <dt>Memory</dt>
            <dd>Shared memory</dd>
          </>
        )}
      </dl>
      {offLine && <p className="slip-off">{offLine}</p>}
    </>
  );
}
