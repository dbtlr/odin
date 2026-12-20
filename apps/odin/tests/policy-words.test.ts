import { expect, test } from 'vite-plus/test';
import {
  defaultSentences,
  problemSentence,
  ruleSentence,
  toolHint,
} from '../src/components/settings/policy/words.ts';
import type { PolicyView } from '../src/policy-api.ts';

// The Policy page's words (DESIGN.md, "Policy"): each rule and each group of
// default rows reads as one sentence.

const schedules = [{ id: 'disk', name: 'Disk check' }];
const said = (rule: Parameters<typeof ruleSentence>[0]['rule']) =>
  ruleSentence({ rule, schedules })
    .map((part) => (typeof part === 'string' ? part : part.tool))
    .join('');

test('a rule names its Principal, its tool or Tool class, and what happens, in one sentence', () => {
  expect(said({ principal: 'owner', tool: 'delete_thread', outcome: 'ask' })).toBe(
    'For you in chat, delete_thread asks you first.',
  );
  expect(said({ principal: 'schedule', tool: 'mimir_create_task', outcome: 'allow' })).toBe(
    'For any Schedule, mimir_create_task runs without asking.',
  );
  expect(
    said({ principal: { schedule: 'disk' }, toolClass: 'consequential', outcome: 'deny' }),
  ).toBe('For Disk check, a Schedule, consequential tools never run.');
  expect(said({ toolClass: 'read', outcome: 'review' })).toBe('For anyone, reads go to the Judge.');
  expect(said({ principal: 'caller', outcome: 'ask' })).toBe(
    'For any Caller, every tool asks you first.',
  );
  expect(
    said({ principal: { trigger: 'alerts' }, toolClass: 'reversible-scoped', outcome: 'allow' }),
  ).toBe('For alerts, a Trigger, reversible and scoped tools run without asking.');
  expect(said({ principal: { caller: 'ci' }, tool: 'deploy', outcome: 'review' })).toBe(
    'For ci, a Caller, deploy goes to the Judge.',
  );
  expect(said({ principal: 'trigger', toolClass: 'read', outcome: 'deny' })).toBe(
    'For any Trigger, reads never run.',
  );
});

test('a rule with no outcome yet says what is missing, and a Schedule gone from the list keeps its id', () => {
  expect(said({ principal: 'owner', tool: 'mimir_create_task' })).toBe(
    'For you in chat, mimir_create_task: choose what happens.',
  );
  expect(said({ principal: { schedule: 'gone-1' }, outcome: 'deny' })).toBe(
    'For gone-1, a Schedule, every tool never runs.',
  );
});

const defaults: PolicyView['defaults'] = [
  { row: 'owner-read', principal: 'owner', toolClass: 'read', outcome: 'allow' },
  {
    row: 'owner-reversible-scoped',
    principal: 'owner',
    toolClass: 'reversible-scoped',
    outcome: 'allow',
  },
  { row: 'owner-consequential', principal: 'owner', toolClass: 'consequential', outcome: 'review' },
  { row: 'schedule-read', principal: 'schedule', toolClass: 'read', outcome: 'allow' },
  {
    row: 'schedule-reversible-scoped',
    principal: 'schedule',
    toolClass: 'reversible-scoped',
    outcome: 'review',
  },
  {
    row: 'schedule-consequential',
    principal: 'schedule',
    toolClass: 'consequential',
    outcome: 'ask',
  },
  { row: 'any-read', toolClass: 'read', outcome: 'allow' },
  { row: 'any-other', outcome: 'ask' },
];

test('the default rows read as one sentence for each Principal', () => {
  expect(defaultSentences(defaults)).toEqual([
    'For you in chat, reads and reversible and scoped tools run; consequential tools go to the Judge.',
    'For a Schedule, reads run; reversible and scoped tools go to the Judge; consequential tools ask you first.',
    'For anyone else, reads run and everything else asks you first.',
  ]);
});

test('the Tool hint names the Tool class and where the tool comes from', () => {
  const tools = [
    { name: 'delete_thread', toolClass: 'consequential' as const },
    { name: 'mimir_create_task', toolClass: 'reversible-scoped' as const, connection: 'mimir' },
  ];
  expect(toolHint({ tool: 'delete_thread' }, tools)).toBe(
    'Consequential tool from Odin’s own tools.',
  );
  expect(toolHint({ tool: 'mimir_create_task' }, tools)).toBe(
    'Reversible and scoped tool from the mimir Connection.',
  );
  expect(toolHint({ tool: 'ops_reboot' }, tools)).toBe(
    'No tool by this name is offered now. The rule applies once one is.',
  );
  expect(toolHint({ toolClass: 'read' }, tools)).toBe(
    'Every read tool, from Odin or a Connection.',
  );
  expect(toolHint({}, tools)).toBe('Every tool, whatever its Tool class.');
});

test('an unreadable rule’s problem uses the glossary’s Tool classes and curly quotes', () => {
  expect(
    problemSentence(
      'names the Tool class "destructive", which is not read, reversible-scoped or consequential',
    ),
  ).toBe(
    'It names the Tool class “destructive”, which is not read, reversible and scoped, or consequential.',
  );
});

test('a Workspace rule covering all tools cannot suggest it authorizes some of them', () => {
  expect(said({ workspace: 'lab', outcome: 'allow' })).toBe(
    'For anyone, this rule can’t authorize any tool.',
  );
});
