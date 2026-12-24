import { expect, test } from 'vite-plus/test';
import { policyInForce, readPolicy } from '../src/policy.ts';
import type { PolicyTable } from '../src/policy.ts';
import { decideFixedCall } from '../src/schedules/fixed-call.ts';
import type { ToolClass } from '../src/tools.ts';

// How an advance approval meets the Policy for the scheduler's fixed call.
// It satisfies the Schedule's default rows only.

const schedule = { kind: 'schedule', name: 'disk-check' } as const;
const approval = { tool: 'fleet_prune', arguments: { days: 7 }, version: '2' };
interface CalledTool {
  readonly name: string;
  readonly toolClass: ToolClass;
  readonly version?: string;
}
const prune = (toolClass: ToolClass = 'consequential', version = '2'): CalledTool => ({
  name: 'fleet_prune',
  toolClass,
  version,
});

const decide = (
  table: PolicyTable,
  {
    tool = prune(),
    argumentsText = '{"days":7}',
    granted = approval,
  }: {
    tool?: CalledTool;
    argumentsText?: string;
    granted?: typeof approval | null;
  } = {},
) =>
  decideFixedCall({
    principal: schedule,
    table,
    tool,
    argumentsText,
    approval: granted,
  });

const defaults = readPolicy(undefined);

test('an exact approval lets the call run where the Schedule default would ask or review', () => {
  expect(decide(defaults)).toMatchObject({ outcome: 'allow', advanceApproval: approval });
  expect(decide(defaults, { tool: prune('reversible-scoped') })).toMatchObject({
    outcome: 'allow',
    advanceApproval: approval,
  });
});

test('without an approval the call follows ordinary Policy', () => {
  expect(decide(defaults, { granted: null })).toMatchObject({
    outcome: 'ask',
    advanceApproval: null,
  });
});

test('another argument, another tool or another version cannot use the approval', () => {
  expect(decide(defaults, { argumentsText: '{"days":1}' })).toMatchObject({
    outcome: 'ask',
    advanceApproval: null,
  });
  expect(
    decide(defaults, { tool: { name: 'fleet_wipe', toolClass: 'consequential', version: '2' } }),
  ).toMatchObject({ outcome: 'ask', advanceApproval: null });
  expect(decide(defaults, { tool: prune('consequential', '3') })).toMatchObject({
    outcome: 'ask',
    advanceApproval: null,
  });
});

test('a tool that enforces no version cannot use an approval', () => {
  const unversioned = { name: 'fleet_prune', toolClass: 'consequential' } as const;
  expect(decide(defaults, { tool: unversioned })).toMatchObject({
    outcome: 'ask',
    advanceApproval: null,
  });
});

test('explicit rules still bind: deny refuses, ask asks, review goes to the Judge', () => {
  for (const outcome of ['deny', 'ask', 'review'] as const) {
    const table = readPolicy({ rules: [{ tool: 'fleet_prune', outcome }] });
    expect(decide(table)).toMatchObject({ outcome, advanceApproval: null });
  }
});

test('an unreadable rule forces a live ask even when the default already asked', () => {
  const table = readPolicy({ rules: [{ toolClass: 'nonsense', outcome: 'allow' }] });
  expect(policyInForce(table).table.unreadable).toHaveLength(1);
  expect(decide(table)).toMatchObject({ outcome: 'ask', advanceApproval: null });
  // A read still runs: an unreadable rule never asks about a Schedule’s read.
  expect(decide(table, { tool: prune('read') })).toMatchObject({ outcome: 'allow' });
});

test('an unreadable rule cannot turn an explicit deny into an Approval', () => {
  const table = readPolicy({
    rules: [
      { tool: 'fleet_prune', outcome: 'deny' },
      { toolClass: 'nonsense', outcome: 'allow' },
    ],
  });
  expect(decide(table)).toMatchObject({
    outcome: 'deny',
    raisedForUnreadableRule: false,
    advanceApproval: null,
  });
});

test.each(['allow', 'review', 'ask', 'deny'] as const)(
  'a Workspace %s applies after an exact Schedule approval satisfies the default',
  (outcome) => {
    const table = readPolicy({ rules: [{ workspace: 'sandbox', outcome }] });
    expect(decide(table)).toEqual({
      outcome,
      rule:
        outcome === 'allow'
          ? { source: 'default', row: 'schedule-consequential' }
          : { source: 'file', rule: 1 },
      raisedForUnreadableRule: false,
      advanceApproval: outcome === 'allow' || outcome === 'review' ? approval : null,
    });
  },
);
