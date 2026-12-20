import { evaluatePolicy } from '../policy.ts';
import type { PolicyDecision, PolicyPrincipal, PolicyTable } from '../policy.ts';
import type { ToolClass } from '../tools.ts';
import { canonicalJson } from './model.ts';
import type { AdvanceApproval } from './model.ts';

// An exact advance approval satisfies only the Schedule's default rows.
// An explicit rule still binds, an unreadable rule still forces an ask for
// anything but a read, and a tool's own check can still raise the outcome.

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

/** Check the exact action before deciding which Schedule default it can satisfy. */
export function decideFixedCall({
  principal,
  table,
  tool,
  argumentsText,
  approval,
}: {
  readonly principal: PolicyPrincipal;
  readonly table: PolicyTable;
  readonly tool: {
    readonly name: string;
    readonly toolClass: ToolClass;
    readonly version?: string;
  };
  readonly argumentsText: string;
  readonly approval: AdvanceApproval | null;
}): PolicyDecision & { readonly advanceApproval: AdvanceApproval | null } {
  const { decision, usedApproval } = evaluatePolicy(
    { table, principal, tool },
    approvalMatches(approval, tool, argumentsText),
  );
  return { ...decision, advanceApproval: usedApproval ? approval : null };
}
