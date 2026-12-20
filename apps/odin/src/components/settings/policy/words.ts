import type {
  PolicyEntry,
  PolicyOutcome,
  PolicyRule,
  PolicyTool,
  PolicyView,
  RulePrincipal,
  ToolClass,
  UnreadableEntry,
} from '../../../policy-api.ts';

// The Policy page's words (apps/odin/DESIGN.md, "Policy"). Each rule reads as
// one sentence: "For {who}, {tool} {what happens}." A tool's name is an
// identifier, so a sentence is a list of parts and the page sets the tool apart.

/** A rule as the page edits it: the file's format, with no outcome until the owner picks one. */
export type RuleValue = Omit<PolicyRule, 'outcome'> & { readonly outcome?: PolicyOutcome };
export type SentencePart = string | { readonly tool: string };
type Schedules = PolicyView['schedules'];

export const classNames: Readonly<Record<ToolClass, string>> = {
  read: 'Read',
  'reversible-scoped': 'Reversible and scoped',
  consequential: 'Consequential',
};

const kindNames = { caller: 'Caller', schedule: 'Schedule', trigger: 'Trigger' } as const;

function named(principal: Exclude<RulePrincipal, string>, schedules: Schedules) {
  if ('schedule' in principal) {
    const name = schedules.find(({ id }) => id === principal.schedule)?.name ?? principal.schedule;
    return `${name}, a Schedule`;
  }
  return 'caller' in principal
    ? `${principal.caller}, a Caller`
    : `${principal.trigger}, a Trigger`;
}

/** Who a rule is for, as its sentence says it after "For". */
export function whoPhrase(principal: RulePrincipal | undefined, schedules: Schedules): string {
  if (principal === undefined) {
    return 'anyone';
  }
  if (principal === 'owner') {
    return 'you in chat';
  }
  return typeof principal === 'string'
    ? `any ${kindNames[principal]}`
    : named(principal, schedules);
}

/** Who a rule is for, as the Who menu lists it. */
export function whoLabel(principal: RulePrincipal | undefined, schedules: Schedules): string {
  if (principal === 'owner') {
    return 'You, in chat';
  }
  if (principal === undefined) {
    return 'Anyone';
  }
  return typeof principal === 'string'
    ? `Any ${kindNames[principal]}`
    : named(principal, schedules);
}

const plural: Readonly<Record<PolicyOutcome, string>> = {
  allow: 'run without asking',
  review: 'go to the Judge',
  ask: 'ask you first',
  deny: 'never run',
};
const singular: Readonly<Record<PolicyOutcome, string>> = {
  allow: 'runs without asking',
  review: 'goes to the Judge',
  ask: 'asks you first',
  deny: 'never runs',
};
const classSubjects: Readonly<Record<ToolClass, string>> = {
  read: 'reads',
  'reversible-scoped': 'reversible and scoped tools',
  consequential: 'consequential tools',
};

/** The tools a rule names, as its sentence's subject: one tool, a Tool class, or every tool. */
export function toolSubject(rule: Pick<RuleValue, 'tool' | 'toolClass'>): SentencePart {
  if (rule.tool !== undefined) {
    return { tool: rule.tool };
  }
  return rule.toolClass === undefined ? 'every tool' : classSubjects[rule.toolClass];
}

export function ruleSentence({
  rule,
  schedules,
}: {
  readonly rule: RuleValue;
  readonly schedules: Schedules;
}): ReadonlyArray<SentencePart> {
  const start = `For ${whoPhrase(rule.principal, schedules)}, `;
  const subject = toolSubject(rule);
  if (rule.outcome === undefined) {
    return [start, subject, ': choose what happens.'];
  }
  const verbs = rule.toolClass === undefined ? singular : plural;
  if (rule.workspace !== undefined) {
    switch (rule.outcome) {
      case 'allow':
        return [
          `${start}this rule can’t authorize `,
          subject === 'every tool' ? 'any tool' : subject,
          '.',
        ];
      case 'review':
        return [
          start,
          subject,
          rule.toolClass === undefined
            ? ' goes to the Judge unless it needs your Approval or is denied.'
            : ' go to the Judge unless they need your Approval or are denied.',
        ];
      case 'ask':
        return [start, subject, ` ${verbs.ask} unless denied.`];
      case 'deny':
        break;
    }
  }
  return [start, subject, ` ${verbs[rule.outcome]}.`];
}

/** The same explanation stays with the rule when the editor opens. */
export function workspaceWarning({ workspace, outcome }: RuleValue) {
  if (workspace === undefined || outcome === undefined) {
    return undefined;
  }
  if (outcome === 'allow') {
    return `Odin can’t apply Allow to “${workspace}” until it can check the Workspace.`;
  }
  const restriction =
    outcome === 'deny'
      ? 'denial'
      : outcome === 'review'
        ? 'review requirement'
        : 'Approval requirement';
  return `This ${restriction} applies everywhere until Odin can check the Workspace “${workspace}”.`;
}

/** The plain text of a sentence, for a label or a note. */
export function sentenceText(parts: ReadonlyArray<SentencePart>): string {
  return parts.map((part) => (typeof part === 'string' ? part : part.tool)).join('');
}

const shortVerbs: Readonly<Record<PolicyOutcome, string>> = {
  allow: 'run',
  review: 'go to the Judge',
  ask: 'ask you first',
  deny: 'never run',
};
const shortSingular: Readonly<Record<PolicyOutcome, string>> = {
  allow: 'runs',
  review: 'goes to the Judge',
  ask: 'asks you first',
  deny: 'never runs',
};

/**
 * The default rows as one sentence for each Principal they name, in their
 * order: the Tool classes that share an outcome go together, and a row for
 * every tool reads as "everything else".
 */
export function defaultSentences(defaults: PolicyView['defaults']): ReadonlyArray<string> {
  const groups: Array<{
    principal: RulePrincipal | undefined;
    rows: Array<(typeof defaults)[number]>;
  }> = [];
  for (const row of defaults) {
    const key = JSON.stringify(row.principal ?? null);
    const group = groups.find((item) => JSON.stringify(item.principal ?? null) === key);
    if (group) {
      group.rows.push(row);
    } else {
      groups.push({ principal: row.principal, rows: [row] });
    }
  }
  const others = groups.length > 1;
  return groups.map(({ principal, rows }) => {
    const clauses: Array<{ outcome: PolicyOutcome; subjects: Array<string> }> = [];
    let everythingElse: PolicyOutcome | undefined;
    for (const row of rows) {
      if (row.toolClass === undefined && row.tool === undefined) {
        everythingElse = row.outcome;
        continue;
      }
      const subject = row.tool ?? classSubjects[row.toolClass ?? 'read'];
      const last = clauses.at(-1);
      if (last?.outcome === row.outcome) {
        last.subjects.push(subject);
      } else {
        clauses.push({ outcome: row.outcome, subjects: [subject] });
      }
    }
    const said = clauses
      .map(({ outcome, subjects }) => `${subjects.join(' and ')} ${shortVerbs[outcome]}`)
      .join('; ');
    const rest =
      everythingElse === undefined
        ? ''
        : `${said ? ' and ' : ''}${said ? 'everything else' : 'every tool'} ${shortSingular[everythingElse]}`;
    const who =
      principal === undefined
        ? others
          ? 'anyone else'
          : 'anyone'
        : principal === 'owner'
          ? 'you in chat'
          : typeof principal === 'string'
            ? `a ${kindNames[principal]}`
            : named(principal, []);
    return `For ${who}, ${said}${rest}.`;
  });
}

/** The hint under Tool: the Tool class with the glossary's term, and where the tool comes from. */
export function toolHint(
  rule: Pick<RuleValue, 'tool' | 'toolClass' | 'workspace'>,
  tools: ReadonlyArray<PolicyTool>,
): string {
  if (rule.tool !== undefined) {
    const listed = tools.find(({ name }) => name === rule.tool);
    if (listed === undefined) {
      return rule.workspace === undefined
        ? 'No tool by this name is offered now. The rule applies once one is.'
        : 'No tool by this name is offered now.';
    }
    const from =
      listed.connection === undefined ? 'Odin’s own tools' : `the ${listed.connection} Connection`;
    return `${classNames[listed.toolClass]} tool from ${from}.`;
  }
  if (rule.toolClass !== undefined) {
    return `Every ${classNames[rule.toolClass].toLowerCase()} tool, from Odin or a Connection.`;
  }
  return 'Every tool, whatever its Tool class.';
}

/** What is wrong with an unreadable rule, as a sentence in the glossary's terms. */
export function problemSentence(problem: string): string {
  const worded = problem
    .replace('reversible-scoped or consequential', 'reversible and scoped, or consequential')
    .replaceAll(/(the (?:Tool class|outcome|field) )"([^"]*)"/g, '$1“$2”');
  return `It ${worded}.`;
}

/** Where an unreadable entry sits, for its heading: a rule by its place, or the whole section. */
export function unreadableName(entry: UnreadableEntry): string {
  return entry.rule === null
    ? 'The setup file’s policy section'
    : `Rule ${entry.rule} from the setup file`;
}

export function isUnreadable(entry: PolicyEntry): entry is UnreadableEntry {
  return 'problem' in entry;
}

/** The Settings index's summary of the table in force. */
export function policySummary(view: PolicyView): string {
  const count = view.rules.length;
  return count === 0
    ? 'No rules · the defaults decide'
    : `${count} ${count === 1 ? 'rule' : 'rules'} · the rest by the defaults`;
}

/** The lasting warning the index shows while the table holds rules the server cannot read. */
export function unreadableSummary(view: PolicyView): string | undefined {
  const unreadable = view.rules.filter(isUnreadable);
  if (unreadable.length === 0) {
    return undefined;
  }
  if (unreadable.some(({ rule }) => rule === null)) {
    return 'The policy section can’t be read';
  }
  return `${unreadable.length} ${unreadable.length === 1 ? 'rule' : 'rules'} can’t be read`;
}
