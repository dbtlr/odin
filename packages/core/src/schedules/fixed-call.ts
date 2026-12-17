import type { PolicyDecision, PolicyTable } from '../policy.ts';
import type { ToolClass } from '../tools.ts';
import { canonicalJson } from './model.ts';
import type { AdvanceApproval } from './model.ts';

// The scheduler's fixed call meets the Policy (ADR-0003, ADR-0012). An exact
// advance approval satisfies the Schedule's general default rows, and
// nothing else: a rule in the file still binds, an unreadable rule still
// forces an ask for anything but a read, and a tool's own check still raises.

/** Whether `approval` covers this exact call: the tool, its complete arguments, and the version the tool enforces now. */
export function approvalMatches(
  approval: AdvanceApproval | null,
  tool: { readonly name: string; readonly version?: string },
  argumentsText: string,
): approval is AdvanceApproval {
  if (approval === null || tool.version === undefined) {
    return false;
  }
  let args: unknown;
  try {
    args = JSON.parse(argumentsText.trim() === '' ? '{}' : argumentsText);
  } catch {
    return false;
  }
  return (
    approval.tool === tool.name &&
    approval.version === tool.version &&
    canonicalJson(args) === canonicalJson(approval.arguments)
  );
}

/**
 * The decision for the scheduler's fixed call: the Policy's, or allow when an
 * exact advance approval satisfies a Schedule default row that would review
 * or ask. `advanceApproval` is the approval it used, or null.
 */
export function decideFixedCall({
  decision,
  table,
  tool,
  argumentsText,
  approval,
}: {
  readonly decision: PolicyDecision;
  readonly table: PolicyTable;
  readonly tool: {
    readonly name: string;
    readonly toolClass: ToolClass;
    readonly version?: string;
  };
  readonly argumentsText: string;
  readonly approval: AdvanceApproval | null;
}): PolicyDecision & { readonly advanceApproval: AdvanceApproval | null } {
  const ordinary = { ...decision, advanceApproval: null };
  if (decision.outcome === 'deny' || !approvalMatches(approval, tool, argumentsText)) {
    return ordinary;
  }
  // While a rule cannot be read, nothing but a read runs without asking.
  if (table.unreadable.length > 0 && tool.toolClass !== 'read') {
    return { ...ordinary, outcome: 'ask', raisedForUnreadableRule: true };
  }
  if (
    decision.rule.source !== 'default' ||
    (decision.outcome !== 'review' && decision.outcome !== 'ask')
  ) {
    return ordinary;
  }
  return { ...decision, outcome: 'allow', advanceApproval: approval };
}
