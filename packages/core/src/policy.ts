import { createHash } from 'node:crypto';
import { Schema } from 'effect';
import {
  PolicyOutcome as PolicyOutcomeSchema,
  PolicyTable as PolicyTableSchema,
  ToolClass as ToolClassSchema,
} from './thread-store/events.ts';
import type {
  PolicyOutcome,
  PolicyRuleRef,
  Principal,
  PolicyTable,
  PrincipalSelector,
  ToolClass,
  ToolSelector,
} from './thread-store/events.ts';

// The Policy is a deterministic function of the Principal, the tool,
// and its Tool class. It never reads a request, the call's arguments, or a
// reply, so nothing the model writes can lower an outcome. The configuration
// file sets up the first table. The Thread store keeps every table the
// owner saves after that (docs/configuration.md, "The Policy").

export type { PolicyOutcome, PolicyRuleRef, PolicyTable } from './thread-store/events.ts';

/**
 * Who is behind a call, as the Policy matches it. A Caller is named by the
 * name the owner approved when it paired. No Trigger exists yet; the file can
 * already name one, so the Policy decides for it too.
 */
export type PolicyPrincipal =
  | { readonly kind: 'owner' }
  | { readonly kind: 'caller' | 'schedule' | 'trigger'; readonly name: string };

/**
 * The Principal of a Run as the Policy matches it. A Schedule is named by its
 * stable id, so a rule that names a Schedule follows it across renames and
 * moves, and no other Schedule matches it. A Caller is named by its own name.
 */
export function policyPrincipalOf(principal: Principal): PolicyPrincipal {
  return principal.kind === 'schedule'
    ? { kind: 'schedule', name: principal.scheduleId }
    : principal;
}

/** What the Policy decided for one call, before the loop acts on it. */
export interface PolicyDecision {
  readonly outcome: PolicyOutcome;
  readonly rule: PolicyRuleRef;
  /** True when an unreadable rule raised the rule's allow or review to ask. */
  readonly raisedForUnreadableRule: boolean;
}

/** The table in force, with the id that every decision from it names: the SHA-256 of its stored form. */
export interface PolicyInForce {
  readonly id: string;
  readonly table: PolicyTable;
}

const any = { match: 'any' } as const;
const ofClass = (toolClass: ToolClass) => ({ match: 'class', toolClass }) as const;
const owner = { match: 'kind', kind: 'owner' } as const;
const schedule = { match: 'kind', kind: 'schedule' } as const;

/**
 * The rows that decide when no rule in the table matches. The owner in chat may
 * read and make reversible and scoped calls, and a Judge reviews its
 * consequential ones. A Schedule may read, a Judge reviews its reversible and
 * scoped calls, and its consequential calls ask the owner. Every other
 * Principal may read and asks for the rest.
 */
export const defaultRows: PolicyTable['defaults'] = [
  { row: 'owner-read', principal: owner, tool: ofClass('read'), outcome: 'allow' },
  {
    row: 'owner-reversible-scoped',
    principal: owner,
    tool: ofClass('reversible-scoped'),
    outcome: 'allow',
  },
  {
    row: 'owner-consequential',
    principal: owner,
    tool: ofClass('consequential'),
    outcome: 'review',
  },
  // A Schedule acts with nobody present and never as the owner.
  { row: 'schedule-read', principal: schedule, tool: ofClass('read'), outcome: 'allow' },
  {
    row: 'schedule-reversible-scoped',
    principal: schedule,
    tool: ofClass('reversible-scoped'),
    outcome: 'review',
  },
  {
    row: 'schedule-consequential',
    principal: schedule,
    tool: ofClass('consequential'),
    outcome: 'ask',
  },
  { row: 'any-read', principal: any, tool: ofClass('read'), outcome: 'allow' },
  { row: 'any-other', principal: any, tool: any, outcome: 'ask' },
];

const ruleFields = new Set(['principal', 'tool', 'toolClass', 'workspace', 'outcome']);

/** How strict an outcome is: a tie between rules takes the strictest. */
const strictness: Readonly<Record<PolicyOutcome, number>> = {
  allow: 0,
  review: 1,
  ask: 2,
  deny: 3,
};

type Rule = PolicyTable['rules'][number];
type Unreadable = PolicyTable['unreadable'][number];
type Json = Schema.Json;

const isJsonObject = Schema.is(Schema.JsonObject);
const isJsonArray = Schema.is(Schema.Array(Schema.Json));
const isName = Schema.is(
  Schema.String.check(Schema.makeFilter((value) => value.trim() !== '' || 'Expected a name')),
);
const isOutcome = Schema.is(PolicyOutcomeSchema);
const isToolClass = Schema.is(ToolClassSchema);
const isPrincipalKind = Schema.is(Schema.Literals(['owner', 'caller', 'schedule', 'trigger']));
const isNamedKind = Schema.is(Schema.Literals(['caller', 'schedule', 'trigger']));

/** Reads a rule's `principal`, or says what is wrong with it. Absent matches any Principal. */
function readPrincipal(value: Json | undefined): PrincipalSelector | string {
  if (value === undefined) {
    return any;
  }
  if (isPrincipalKind(value)) {
    return { match: 'kind', kind: value };
  }
  if (isJsonObject(value)) {
    const entries = Object.entries(value);
    const [entry] = entries;
    if (entries.length === 1 && entry !== undefined) {
      const [kind, name] = entry;
      if (isNamedKind(kind) && isName(name)) {
        return { match: 'named', kind, name };
      }
    }
  }
  return `names the Principal ${JSON.stringify(value)}: write owner, caller, schedule or trigger, or name one, as in {"caller": "ci"}`;
}

/** Reads a rule's `tool` and `toolClass`, or says what is wrong. Neither matches any tool. */
function readTool(rule: Schema.JsonObject): ToolSelector | string {
  const { tool, toolClass } = rule;
  if (tool !== undefined && toolClass !== undefined) {
    return 'names both a tool and a Tool class: a rule names one of them, or neither for any tool';
  }
  if (tool !== undefined) {
    return isName(tool) ? { match: 'named', name: tool } : 'names a tool that is not a name';
  }
  if (toolClass !== undefined) {
    return isToolClass(toolClass)
      ? ofClass(toolClass)
      : `names the Tool class ${JSON.stringify(toolClass)}, which is not read, reversible-scoped or consequential`;
  }
  return any;
}

function readOutcome(value: Json | undefined): PolicyOutcome | { readonly problem: string } {
  if (value === undefined) {
    return { problem: 'has no outcome: write allow, review, ask or deny' };
  }
  return isOutcome(value)
    ? value
    : {
        problem: `has the outcome ${JSON.stringify(value)}, which is not allow, review, ask or deny`,
      };
}

/** Reads one rule of the file, at place `place`, into the table's shape, or says what is wrong with it. */
function readRule(written: Json, place: number): Rule | Unreadable {
  const unreadable = (problems: ReadonlyArray<string>): Unreadable => ({
    rule: place,
    problem: problems.join('; '),
    written: JSON.stringify(written),
  });
  if (!isJsonObject(written)) {
    return unreadable(['is not an object']);
  }
  const problems = Object.keys(written)
    .filter((field) => !ruleFields.has(field))
    .map((field) => `has the field ${JSON.stringify(field)}, which a rule does not take`);
  const principal = readPrincipal(written['principal']);
  const tool = readTool(written);
  const outcome = readOutcome(written['outcome']);
  const workspace = written['workspace'];
  if (typeof principal === 'string') {
    problems.push(principal);
  }
  if (typeof tool === 'string') {
    problems.push(tool);
  }
  if (workspace !== undefined && !isName(workspace)) {
    problems.push('names a Workspace that is not a name');
  }
  if (typeof outcome !== 'string') {
    problems.push(outcome.problem);
  }
  if (
    problems.length > 0 ||
    typeof principal === 'string' ||
    typeof tool === 'string' ||
    typeof outcome !== 'string'
  ) {
    return unreadable(problems);
  }
  return {
    rule: place,
    principal,
    tool,
    workspace: isName(workspace) ? workspace : null,
    outcome,
  };
}

function tableOf(rules: ReadonlyArray<Rule>, unreadable: ReadonlyArray<Unreadable>): PolicyTable {
  return { rules, unreadable, defaults: defaultRows };
}

/**
 * Reads the policy section of the configuration file into a table. It never
 * fails: a rule it cannot read is kept, with what is wrong, as an unreadable
 * rule, and the rules it can read still apply. A section that is absent gives
 * the default rows alone.
 */
export function readPolicy(section: Json | undefined): PolicyTable {
  if (section === undefined) {
    return tableOf([], []);
  }
  const sectionProblem = (problem: string): Unreadable => ({
    rule: null,
    problem,
    written: JSON.stringify(section),
  });
  // A section with no rules field has no rules. One whose rules field is
  // anything but a list, null included, is a mistake to report.
  const rules = !isJsonObject(section) ? undefined : 'rules' in section ? section['rules'] : [];
  if (!isJsonObject(section) || !isJsonArray(rules)) {
    return tableOf([], [sectionProblem('is not an object with a rules list')]);
  }
  const sectionProblems = Object.keys(section)
    .filter((field) => field !== 'rules')
    .map((field) =>
      sectionProblem(
        `has the field ${JSON.stringify(field)}, which the policy section does not take`,
      ),
    );
  const read = rules.map((rule, index) => readRule(rule, index + 1));
  return tableOf(
    read.filter((rule): rule is Rule => 'outcome' in rule),
    [...sectionProblems, ...read.filter((rule): rule is Unreadable => 'problem' in rule)],
  );
}

const workspaceEffects: Readonly<Record<PolicyOutcome, string>> = {
  allow: 'This rule grants no access.',
  review:
    'Matching calls require review everywhere unless they already require Approval or are denied.',
  ask: 'Matching calls require Approval everywhere unless denied.',
  deny: 'Matching calls are denied everywhere.',
};

/** Warn about limitations of the table in force, including on restart. */
export function policyWarnings(table: PolicyTable): ReadonlyArray<string> {
  const warnings = table.unreadable.map(({ rule, problem }) =>
    rule === null
      ? `The policy section cannot be read: it ${problem}. Until it is fixed, every tool call asks the owner first, except reads in the owner’s chats and Schedules. Direct calls are refused.`
      : `The policy’s rule ${rule} cannot be read: it ${problem}. The other rules still apply. Until the rule is fixed, every tool call that is not denied asks the owner first, except reads in the owner’s chats and Schedules. Direct calls are refused.`,
  );
  for (const { rule, workspace, outcome } of table.rules) {
    if (workspace !== null) {
      warnings.push(
        `Policy rule ${rule} names Workspace ${JSON.stringify(workspace)}. Odin cannot check the Workspace yet. ${workspaceEffects[outcome]}`,
      );
    }
  }
  return warnings;
}

const storedForm = Schema.encodeSync(Schema.fromJsonString(PolicyTableSchema));

/**
 * Names `table` by the SHA-256 of its stored form, so the same table always
 * has the same id, whether it was read from the file, saved by the owner or
 * read back from the store.
 */
export function policyInForce(table: PolicyTable): PolicyInForce {
  return { id: createHash('sha256').update(storedForm(table)).digest('hex'), table };
}

/** Whether two tables hold the same rules, readable or not, whatever their default rows. */
export function sameRules(a: PolicyTable, b: PolicyTable): boolean {
  return storedForm({ ...a, defaults: [] }) === storedForm({ ...b, defaults: [] });
}

/** Whether two tables have the same default rows. */
export function sameDefaults(a: PolicyTable, b: PolicyTable): boolean {
  return (
    storedForm({ rules: [], unreadable: [], defaults: a.defaults }) ===
    storedForm({ rules: [], unreadable: [], defaults: b.defaults })
  );
}

/** The warning at start when the file's policy section differs from the stored table, which Odin uses. */
export const policyFileDiffers =
  "The policy section of the configuration file differs from the Policy in the Thread store, which Odin uses. Edit the Policy in Settings; Odin reads the file's policy section only to set up a new Thread store.";

/**
 * The table the owner's `rules` make with the server's default rows, or the
 * first rule that cannot be read, by its place counted from 1 and what is
 * wrong with it. A save stores no unreadable rule.
 */
export function ownerTable(
  rules: ReadonlyArray<Json>,
):
  | { readonly kind: 'readable'; readonly policy: PolicyInForce }
  | { readonly kind: 'unreadable'; readonly rule: number; readonly problem: string } {
  const table = readPolicy({ rules: [...rules] });
  // A list of rules has no problem of the whole section, so each entry names its rule.
  const [unreadable] = table.unreadable;
  return unreadable === undefined
    ? { kind: 'readable', policy: policyInForce(table) }
    : { kind: 'unreadable', rule: unreadable.rule ?? 1, problem: unreadable.problem };
}

/** The Policy with no policy section: the default rows alone. */
export const defaultPolicy: PolicyInForce = policyInForce(readPolicy(undefined));

/** A rule or a default row, as the ranking sees it. */
interface Candidate {
  readonly ref: PolicyRuleRef;
  readonly principal: PrincipalSelector;
  readonly tool: ToolSelector;
  readonly outcome: PolicyOutcome;
}

function matchesPrincipal(selector: PrincipalSelector, principal: PolicyPrincipal): boolean {
  switch (selector.match) {
    case 'any':
      return true;
    case 'kind':
      return selector.kind === principal.kind;
    case 'named':
      return (
        'name' in principal && selector.kind === principal.kind && selector.name === principal.name
      );
    default: {
      const _exhaustive: never = selector;
      return _exhaustive;
    }
  }
}

function matchesTool(
  selector: ToolSelector,
  tool: { readonly name: string; readonly toolClass: ToolClass },
): boolean {
  switch (selector.match) {
    case 'any':
      return true;
    case 'class':
      return selector.toolClass === tool.toolClass;
    case 'named':
      return selector.name === tool.name;
    default: {
      const _exhaustive: never = selector;
      return _exhaustive;
    }
  }
}

/** How specific a column is: a name over a kind or a Tool class, over any. */
const specificity = (selector: PrincipalSelector | ToolSelector): number =>
  selector.match === 'named' ? 2 : selector.match === 'any' ? 0 : 1;

/**
 * Whether `a` ranks above `b`: at least as specific on every column and more
 * specific on one. Only rules without a Workspace compete on specificity.
 */
function outranks(a: Candidate, b: Candidate): boolean {
  const principal = specificity(a.principal) - specificity(b.principal);
  const tool = specificity(a.tool) - specificity(b.tool);
  return principal >= 0 && tool >= 0 && principal + tool > 0;
}

/**
 * The rule that decides among `matching`: of the rules that no other matching
 * rule outranks, the strictest, and the first in order among equals.
 */
function winner(matching: ReadonlyArray<Candidate>): Candidate | undefined {
  const top = matching.filter((candidate) => !matching.some((other) => outranks(other, candidate)));
  return top.reduce<Candidate | undefined>(stricter, undefined);
}

/** Keep the first candidate on a tie, including the ordinary decision. */
function stricter(best: Candidate | undefined, candidate: Candidate): Candidate {
  return best === undefined || strictness[candidate.outcome] > strictness[best.outcome]
    ? candidate
    : best;
}

interface PolicyCall {
  readonly table: PolicyTable;
  readonly principal: PolicyPrincipal;
  readonly tool: { readonly name: string; readonly toolClass: ToolClass };
}

export function decidePolicy(call: PolicyCall): PolicyDecision {
  return evaluatePolicy(call, false).decision;
}

/**
 * Only the scheduler can satisfy a default in advance. Apply that before
 * Workspace restrictions so even a restriction tied with the default holds.
 */
export function evaluatePolicy({ table, principal, tool }: PolicyCall, approvedFixedCall: boolean) {
  const matches = (candidate: Candidate) =>
    matchesPrincipal(candidate.principal, principal) && matchesTool(candidate.tool, tool);
  const fromFile = table.rules
    .map((rule) => ({ ...rule, ref: { source: 'file' as const, rule: rule.rule } }))
    .filter(matches);
  const fromDefaults = table.defaults
    .map((row): Candidate => ({ ...row, ref: { source: 'default', row: row.row } }))
    .filter(matches);
  // The last default row matches every call, so a winner always exists.
  const ordinary: Candidate = winner(fromFile.filter((rule) => rule.workspace === null)) ??
    winner(fromDefaults) ?? {
      ref: { source: 'default', row: 'any-other' },
      principal: any,
      tool: any,
      outcome: 'ask',
    };
  const satisfied =
    approvedFixedCall &&
    principal.kind === 'schedule' &&
    ordinary.ref.source === 'default' &&
    (ordinary.outcome === 'ask' || ordinary.outcome === 'review');
  const base: Candidate = satisfied ? { ...ordinary, outcome: 'allow' } : ordinary;
  // No call has a Workspace yet. Every matching restriction can tighten
  // the result, even when a more specific rule would grant access.
  const decided = fromFile
    .filter((rule) => rule.workspace !== null)
    .reduce<Candidate>(stricter, base);
  // The unreadable rule might have kept this Caller from this read, so only
  // the other Principals' reads are exempt.
  const raise =
    table.unreadable.length > 0 &&
    (tool.toolClass !== 'read' || principal.kind === 'caller') &&
    (decided.outcome === 'allow' || decided.outcome === 'review');
  const outcome = raise ? 'ask' : decided.outcome;
  return {
    decision: { outcome, rule: decided.ref, raisedForUnreadableRule: raise },
    usedApproval: satisfied && (outcome === 'allow' || outcome === 'review'),
  };
}
