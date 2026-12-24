import type { Schema } from 'effect';
import { describe, expect, test } from 'vite-plus/test';
import { decidePolicy, policyInForce, policyWarnings, readPolicy } from '../src/policy.ts';
import type { PolicyPrincipal } from '../src/policy.ts';
import type { ToolClass } from '../src/tools.ts';

// The Policy is a pure function of the Principal, the tool and its Tool
// class. Each row below is one call to it.

const owner: PolicyPrincipal = { kind: 'owner' };
const ciCaller: PolicyPrincipal = { kind: 'caller', name: 'ci' };
const otherCaller: PolicyPrincipal = { kind: 'caller', name: 'stranger' };
const nightly: PolicyPrincipal = { kind: 'schedule', name: 'nightly' };
const webhook: PolicyPrincipal = { kind: 'trigger', name: 'deploys' };

const tool = (name: string, toolClass: ToolClass) => ({ name, toolClass });
const lookup = tool('lookup_word', 'read');
const rename = tool('rename_thread', 'reversible-scoped');
const sendNote = tool('send_note', 'consequential');
const deleteProd = tool('delete_prod', 'consequential');

interface Row {
  readonly name: string;
  readonly rules?: ReadonlyArray<Schema.Json>;
  readonly principal: PolicyPrincipal;
  readonly tool: { readonly name: string; readonly toolClass: ToolClass };
  readonly outcome: string;
  /** The rule that gave the outcome: its place in the file, or a default row. */
  readonly rule:
    | { readonly source: 'file'; readonly rule: number }
    | { readonly source: 'default'; readonly row: string };
  readonly raised?: boolean;
}

const rows: ReadonlyArray<Row> = [
  // The default rows, with no policy section.
  {
    name: 'the owner reads',
    principal: owner,
    tool: lookup,
    outcome: 'allow',
    rule: { source: 'default', row: 'owner-read' },
  },
  {
    name: 'the owner makes a reversible and scoped call',
    principal: owner,
    tool: rename,
    outcome: 'allow',
    rule: { source: 'default', row: 'owner-reversible-scoped' },
  },
  {
    name: 'the owner makes a consequential call',
    principal: owner,
    tool: sendNote,
    outcome: 'review',
    rule: { source: 'default', row: 'owner-consequential' },
  },
  {
    name: 'a Caller reads',
    principal: ciCaller,
    tool: lookup,
    outcome: 'allow',
    rule: { source: 'default', row: 'any-read' },
  },
  {
    name: 'a Caller makes a reversible and scoped call',
    principal: ciCaller,
    tool: rename,
    outcome: 'ask',
    rule: { source: 'default', row: 'any-other' },
  },
  {
    name: 'a Schedule reads',
    principal: nightly,
    tool: lookup,
    outcome: 'allow',
    rule: { source: 'default', row: 'schedule-read' },
  },
  {
    name: 'a Schedule makes a reversible and scoped call, which the Judge reviews',
    principal: nightly,
    tool: rename,
    outcome: 'review',
    rule: { source: 'default', row: 'schedule-reversible-scoped' },
  },
  {
    name: 'a Schedule makes a consequential call, which asks the owner',
    principal: nightly,
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'default', row: 'schedule-consequential' },
  },
  {
    name: 'a rule naming one Schedule overrides its default row',
    rules: [{ principal: { schedule: 'nightly' }, tool: 'send_note', outcome: 'allow' }],
    principal: nightly,
    tool: sendNote,
    outcome: 'allow',
    rule: { source: 'file', rule: 1 },
  },
  {
    name: 'a rule naming one Schedule leaves another Schedule to its defaults',
    rules: [{ principal: { schedule: 'nightly' }, tool: 'send_note', outcome: 'allow' }],
    principal: { kind: 'schedule', name: 'weekly' },
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'default', row: 'schedule-consequential' },
  },
  {
    name: 'a rule naming a tool for every Schedule pins it',
    rules: [{ principal: 'schedule', tool: 'rename_thread', outcome: 'deny' }],
    principal: nightly,
    tool: rename,
    outcome: 'deny',
    rule: { source: 'file', rule: 1 },
  },
  {
    name: 'a Trigger reads',
    principal: webhook,
    tool: lookup,
    outcome: 'allow',
    rule: { source: 'default', row: 'any-read' },
  },

  // An unknown Principal: one that no rule names falls to the default rows.
  {
    name: 'a Caller no rule names gets the defaults',
    rules: [{ principal: { caller: 'ci' }, outcome: 'allow' }],
    principal: otherCaller,
    tool: rename,
    outcome: 'ask',
    rule: { source: 'default', row: 'any-other' },
  },
  {
    name: 'a Principal kind no rule names gets the defaults',
    rules: [{ principal: 'caller', outcome: 'deny' }],
    principal: webhook,
    tool: lookup,
    outcome: 'allow',
    rule: { source: 'default', row: 'any-read' },
  },

  // A rule in the file ranks above every default row.
  {
    name: 'a general rule in the file beats a specific default row',
    rules: [{ outcome: 'ask' }],
    principal: owner,
    tool: lookup,
    outcome: 'ask',
    rule: { source: 'file', rule: 1 },
  },
  {
    name: 'a file rule can loosen a default',
    rules: [{ principal: 'owner', toolClass: 'consequential', outcome: 'allow' }],
    principal: owner,
    tool: sendNote,
    outcome: 'allow',
    rule: { source: 'file', rule: 1 },
  },

  // A named tool.
  {
    name: 'a rule that names a tool beats one for its Tool class',
    rules: [
      { toolClass: 'consequential', outcome: 'allow' },
      { tool: 'delete_prod', outcome: 'ask' },
    ],
    principal: owner,
    tool: deleteProd,
    outcome: 'ask',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'a rule that names a tool leaves other tools of its class alone',
    rules: [
      { toolClass: 'consequential', outcome: 'allow' },
      { tool: 'delete_prod', outcome: 'ask' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'allow',
    rule: { source: 'file', rule: 1 },
  },

  // Ranking: more specific only when at least as specific on every column.
  {
    name: 'a named Principal beats its kind on the same tool column',
    rules: [
      { principal: 'caller', toolClass: 'reversible-scoped', outcome: 'deny' },
      { principal: { caller: 'ci' }, toolClass: 'reversible-scoped', outcome: 'allow' },
    ],
    principal: ciCaller,
    tool: rename,
    outcome: 'allow',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'a kind beats any Principal on the same tool column',
    rules: [
      { toolClass: 'read', outcome: 'allow' },
      { principal: 'trigger', toolClass: 'read', outcome: 'deny' },
    ],
    principal: webhook,
    tool: lookup,
    outcome: 'deny',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'a rule more specific on both columns wins over a stricter one',
    rules: [
      { principal: 'caller', tool: 'delete_prod', outcome: 'deny' },
      { principal: { caller: 'ci' }, toolClass: 'consequential', outcome: 'allow' },
      { principal: { caller: 'ci' }, tool: 'delete_prod', outcome: 'review' },
    ],
    principal: ciCaller,
    tool: deleteProd,
    outcome: 'review',
    rule: { source: 'file', rule: 3 },
  },

  // Ties: rules not ordered by specificity take the stricter outcome.
  {
    name: 'a named Principal on a class and a kind on a named tool tie, and deny wins',
    rules: [
      { principal: 'caller', tool: 'delete_prod', outcome: 'deny' },
      { principal: { caller: 'ci' }, toolClass: 'consequential', outcome: 'allow' },
    ],
    principal: ciCaller,
    tool: deleteProd,
    outcome: 'deny',
    rule: { source: 'file', rule: 1 },
  },
  {
    name: 'a named Principal on any tool and any Principal on a Tool class tie, though the name is more specific',
    rules: [
      { principal: { caller: 'ci' }, outcome: 'allow' },
      { toolClass: 'consequential', outcome: 'deny' },
    ],
    principal: ciCaller,
    tool: sendNote,
    outcome: 'deny',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'a tie between ask and review takes ask',
    rules: [
      { principal: 'owner', outcome: 'review' },
      { toolClass: 'consequential', outcome: 'ask' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'a tie between review and allow takes review',
    rules: [
      { principal: 'owner', outcome: 'allow' },
      { toolClass: 'consequential', outcome: 'review' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'review',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'two equal rules tie, and the stricter one wins whatever its place',
    rules: [
      { toolClass: 'consequential', outcome: 'ask' },
      { toolClass: 'consequential', outcome: 'allow' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'file', rule: 1 },
  },
  {
    name: 'two equal rules with one outcome name the first',
    rules: [
      { toolClass: 'consequential', outcome: 'deny' },
      { toolClass: 'consequential', outcome: 'deny' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'deny',
    rule: { source: 'file', rule: 1 },
  },

  // A Workspace rule can only tighten the decision without it.
  {
    name: 'a Workspace allow cannot replace the default review',
    rules: [{ toolClass: 'consequential', workspace: 'scratch', outcome: 'allow' }],
    principal: owner,
    tool: sendNote,
    outcome: 'review',
    rule: { source: 'default', row: 'owner-consequential' },
  },
  {
    name: 'a Workspace allow cannot replace an explicit ask',
    rules: [
      { toolClass: 'consequential', workspace: 'scratch', outcome: 'allow' },
      { toolClass: 'consequential', outcome: 'ask' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'file', rule: 2 },
  },

  {
    name: 'a Workspace review leaves a Schedule’s default ask in force',
    rules: [{ tool: 'send_note', workspace: 'home', outcome: 'review' }],
    principal: nightly,
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'default', row: 'schedule-consequential' },
  },
  {
    name: 'the first strictest Workspace rule holds even against a more specific grant',
    rules: [
      { tool: 'send_note', principal: 'owner', outcome: 'allow' },
      { tool: 'send_note', workspace: 'scratch', outcome: 'ask' },
      { workspace: 'home', outcome: 'deny' },
      { tool: 'send_note', workspace: 'scratch', outcome: 'deny' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'deny',
    rule: { source: 'file', rule: 3 },
  },
  {
    name: 'only matching Workspace restrictions apply and ties keep the ordinary rule',
    rules: [
      { workspace: 'scratch', outcome: 'ask' },
      { principal: 'schedule', workspace: 'home', outcome: 'deny' },
      { toolClass: 'read', workspace: 'home', outcome: 'deny' },
      { outcome: 'ask' },
    ],
    principal: owner,
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'file', rule: 4 },
  },

  // An unreadable rule: the readable rules apply, and no call runs without
  // asking other than a read by a Principal that is not a Caller.
  {
    name: 'an unreadable rule raises an allow to ask',
    rules: [{ toolClass: 'destructive', outcome: 'deny' }, { outcome: 'allow' }],
    principal: owner,
    tool: rename,
    outcome: 'ask',
    rule: { source: 'file', rule: 2 },
    raised: true,
  },
  {
    name: 'an unreadable rule raises a review to ask',
    rules: [{ tool: 'delete_prod', outcome: 'block' }],
    principal: owner,
    tool: sendNote,
    outcome: 'ask',
    rule: { source: 'default', row: 'owner-consequential' },
    raised: true,
  },
  {
    name: 'an unreadable rule leaves a readable deny as deny',
    rules: [{ outcome: 'block' }, { toolClass: 'consequential', outcome: 'deny' }],
    principal: owner,
    tool: sendNote,
    outcome: 'deny',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'an unreadable rule leaves a read allowed',
    rules: [{ principal: 'admin', outcome: 'deny' }],
    principal: owner,
    tool: lookup,
    outcome: 'allow',
    rule: { source: 'default', row: 'owner-read' },
  },
  {
    name: 'an unreadable rule leaves a Schedule’s read allowed',
    rules: [{ principal: 'admin', outcome: 'deny' }],
    principal: nightly,
    tool: lookup,
    outcome: 'allow',
    rule: { source: 'default', row: 'schedule-read' },
  },
  {
    name: 'an unreadable rule raises a Caller’s allowed read to ask',
    rules: [{ principal: 'admin', outcome: 'deny' }],
    principal: ciCaller,
    tool: lookup,
    outcome: 'ask',
    rule: { source: 'default', row: 'any-read' },
    raised: true,
  },
  {
    name: 'an unreadable rule raises a Caller’s reviewed read to ask',
    rules: [{ wat: true }, { principal: { caller: 'ci' }, outcome: 'review' }],
    principal: ciCaller,
    tool: lookup,
    outcome: 'ask',
    rule: { source: 'file', rule: 2 },
    raised: true,
  },
  {
    name: 'an unreadable rule leaves a Caller’s denied read denied',
    rules: [{ wat: true }, { principal: 'caller', outcome: 'deny' }],
    principal: ciCaller,
    tool: lookup,
    outcome: 'deny',
    rule: { source: 'file', rule: 2 },
  },
  {
    name: 'an unreadable rule leaves a read that a rule denies denied',
    rules: [{ wat: true }, { toolClass: 'read', outcome: 'deny' }],
    principal: owner,
    tool: lookup,
    outcome: 'deny',
    rule: { source: 'file', rule: 2 },
  },
];

describe('the Policy decides a tool call', () => {
  test.each(rows)('$name', (row) => {
    const table = readPolicy(row.rules === undefined ? undefined : { rules: row.rules });
    expect(decidePolicy({ table, principal: row.principal, tool: row.tool })).toEqual({
      outcome: row.outcome,
      rule: row.rule,
      raisedForUnreadableRule: row.raised ?? false,
    });
  });
});

describe('reading the policy section', () => {
  test.each<{ name: string; rule: Schema.Json; problem: string }>([
    { name: 'not an object', rule: 'nope', problem: 'is not an object' },
    {
      name: 'no outcome',
      rule: { toolClass: 'read' },
      problem: 'has no outcome: write allow, review, ask or deny',
    },
    {
      name: 'an unknown outcome',
      rule: { outcome: 'block' },
      problem: 'has the outcome "block", which is not allow, review, ask or deny',
    },
    {
      name: 'an unknown Tool class',
      rule: { toolClass: 'destructive', outcome: 'deny' },
      problem:
        'names the Tool class "destructive", which is not read, reversible-scoped or consequential',
    },
    {
      name: 'an unknown Principal kind',
      rule: { principal: 'admin', outcome: 'deny' },
      problem:
        'names the Principal "admin": write owner, caller, schedule or trigger, or name one, as in {"caller": "ci"}',
    },
    {
      name: 'a named owner',
      rule: { principal: { owner: 'me' }, outcome: 'deny' },
      problem:
        'names the Principal {"owner":"me"}: write owner, caller, schedule or trigger, or name one, as in {"caller": "ci"}',
    },
    {
      name: 'a tool that is not a name',
      rule: { tool: 7, outcome: 'deny' },
      problem: 'names a tool that is not a name',
    },
    {
      name: 'a Workspace that is not a name',
      rule: { workspace: '', outcome: 'deny' },
      problem: 'names a Workspace that is not a name',
    },
    {
      name: 'both a tool and a Tool class',
      rule: { tool: 'send_note', toolClass: 'consequential', outcome: 'deny' },
      problem:
        'names both a tool and a Tool class: a rule names one of them, or neither for any tool',
    },
    {
      name: 'a field a rule does not take',
      rule: { toolclass: 'read', outcome: 'deny' },
      problem: 'has the field "toolclass", which a rule does not take',
    },
  ])(
    'a rule with $name is unreadable, named by its place and what is wrong',
    ({ rule, problem }) => {
      const table = readPolicy({ rules: [{ outcome: 'allow' }, rule] });
      expect(table.unreadable).toEqual([{ rule: 2, problem, written: JSON.stringify(rule) }]);
      expect(table.rules).toHaveLength(1);
    },
  );

  test.each<{ name: string; section: Schema.Json; problem: string }>([
    { name: 'not an object', section: ['allow'], problem: 'is not an object with a rules list' },
    {
      name: 'rules that are not a list',
      section: { rules: {} },
      problem: 'is not an object with a rules list',
    },
    {
      name: 'a rules value that is null',
      section: { rules: null },
      problem: 'is not an object with a rules list',
    },
    {
      name: 'an unknown field',
      section: { rules: [], rule: [] },
      problem: 'has the field "rule", which the policy section does not take',
    },
  ])('a policy section with $name is unreadable as a whole', ({ section, problem }) => {
    expect(readPolicy(section).unreadable).toEqual([
      { rule: null, problem, written: JSON.stringify(section) },
    ]);
  });

  test('a policy section with no rules field has no rules and nothing to report', () => {
    const table = readPolicy({});
    expect(table.unreadable).toEqual([]);
    expect(table.rules).toEqual([]);
  });

  test('an unreadable section leaves no call to run without asking but a read that is not a Caller’s', () => {
    const table = readPolicy('allow everything');
    expect(decidePolicy({ table, principal: owner, tool: rename }).outcome).toBe('ask');
    expect(decidePolicy({ table, principal: owner, tool: lookup }).outcome).toBe('allow');
    expect(decidePolicy({ table, principal: ciCaller, tool: lookup }).outcome).toBe('ask');
  });

  test('a readable rule is kept in the shape the table records', () => {
    const table = readPolicy({
      rules: [
        {
          principal: { schedule: 'nightly' },
          tool: 'send_note',
          workspace: 'home',
          outcome: 'ask',
        },
      ],
    });
    expect(table.rules).toEqual([
      {
        rule: 1,
        principal: { match: 'named', kind: 'schedule', name: 'nightly' },
        tool: { match: 'named', name: 'send_note' },
        workspace: 'home',
        outcome: 'ask',
      },
    ]);
  });
});

describe('warnings for an unreadable table', () => {
  test('each unreadable rule warns with its place, what is wrong, and what Odin does instead', () => {
    const table = readPolicy({
      rules: [{ outcome: 'allow' }, { toolClass: 'destructive', outcome: 'deny' }],
    });
    expect(policyWarnings(table)).toEqual([
      'The policy’s rule 2 cannot be read: it names the Tool class "destructive", which is not read, reversible-scoped or consequential. The other rules still apply. Until the rule is fixed, every tool call that is not denied asks the owner first, except reads in the owner’s chats and Schedules. Direct calls are refused.',
    ]);
  });

  test('an unreadable section warns once', () => {
    expect(policyWarnings(readPolicy(7))).toEqual([
      'The policy section cannot be read: it is not an object with a rules list. Until it is fixed, every tool call asks the owner first, except reads in the owner’s chats and Schedules. Direct calls are refused.',
    ]);
  });

  test('a readable table warns of nothing', () => {
    expect(policyWarnings(readPolicy({ rules: [{ outcome: 'deny' }] }))).toEqual([]);
    expect(policyWarnings(readPolicy(undefined))).toEqual([]);
  });
});

describe('the table in force', () => {
  test('is named by its content, so the same table read twice has one id', () => {
    const section = { rules: [{ toolClass: 'consequential', outcome: 'ask' }] };
    expect(policyInForce(readPolicy(section)).id).toBe(policyInForce(readPolicy(section)).id);
  });

  test('changes its id when a rule changes, or when only the defaults apply', () => {
    const asks = policyInForce(
      readPolicy({ rules: [{ toolClass: 'consequential', outcome: 'ask' }] }),
    );
    const denies = policyInForce(
      readPolicy({ rules: [{ toolClass: 'consequential', outcome: 'deny' }] }),
    );
    const defaults = policyInForce(readPolicy(undefined));
    expect(new Set([asks.id, denies.id, defaults.id]).size).toBe(3);
  });

  test('holds the default rows, so a record of it shows every row that could decide', () => {
    expect(policyInForce(readPolicy(undefined)).table.defaults.map(({ row }) => row)).toEqual([
      'owner-read',
      'owner-reversible-scoped',
      'owner-consequential',
      'schedule-read',
      'schedule-reversible-scoped',
      'schedule-consequential',
      'any-read',
      'any-other',
    ]);
  });
});
