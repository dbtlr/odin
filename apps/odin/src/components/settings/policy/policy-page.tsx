import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '@ui-sdk/react/combobox';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import type {
  PolicyOutcome,
  PolicyTool,
  PolicyView,
  RulePrincipal,
  ToolClass,
  UnreadableEntry,
  Verdict,
} from '../../../policy-api.ts';
import { ApprovalGlyph } from '../../chat/approval.tsx';
import { Chevron } from '../../chat/chevron.tsx';
import { activity, clock } from '../../chat/status.tsx';
import { placeSearch } from '../../schedules/place.ts';
import { Alert, Back, Check, Pen, Progress } from '../glyphs.tsx';
import { Note } from '../note.tsx';
import { useFocusAfterSave } from '../section-page.tsx';
import { blockedReason, edited } from './use-policy.ts';
import type { DraftEntry, PolicyState, RuleFor } from './use-policy.ts';
import {
  classNames,
  defaultSentences,
  problemSentence,
  ruleSentence,
  toolHint,
  unreadableName,
  whoLabel,
  workspaceWarning,
} from './words.ts';
import type { RuleValue, SentencePart } from './words.ts';

/** A sentence with each tool's name set as an identifier. */
function Sentence({ parts }: { readonly parts: ReadonlyArray<SentencePart> }) {
  return (
    <>
      {parts.map((part, index) =>
        typeof part === 'string' ? (
          part
        ) : (
          <code key={index} className="tool-name">
            {part.tool}
          </code>
        ),
      )}
    </>
  );
}

const Plus = () => (
  <svg
    aria-hidden="true"
    width="18"
    height="18"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
  >
    <path d="M10 4v12M4 10h12" />
  </svg>
);

const workspaceOutcomes: Readonly<Record<PolicyOutcome, string>> = {
  allow: 'Grants no extra access. Other rules and defaults still decide.',
  review:
    'Requires Judge review everywhere unless the call already needs your Approval or is denied.',
  ask: 'Requires your Approval everywhere unless the call is denied.',
  deny: 'Blocks the call everywhere.',
};

const outcomes: ReadonlyArray<{
  readonly value: PolicyOutcome;
  readonly label: string;
  readonly explain: (name: string) => string;
}> = [
  { value: 'allow', label: 'Allow', explain: () => 'Runs without asking you.' },
  {
    value: 'review',
    label: 'Review',
    explain: () => 'The Judge reads each call, then lets it run or asks you.',
  },
  { value: 'ask', label: 'Ask', explain: () => 'Each call waits for your Approval.' },
  {
    value: 'deny',
    label: 'Deny',
    explain: (name) => `Never runs. ${name} is told the Policy denies it.`,
  },
];

// A Who choice as the menu's value: the Principal's kind, or its kind and name.
function whoKey(principal: RulePrincipal | undefined): string {
  if (principal === undefined) {
    return 'anyone';
  }
  if (typeof principal === 'string') {
    return principal;
  }
  const [[kind, name] = ['schedule', '']] = Object.entries(principal);
  return `${kind}:${name}`;
}
function principalOf(key: string): RulePrincipal | undefined {
  if (key === 'anyone') {
    return undefined;
  }
  const at = key.indexOf(':');
  if (at === -1) {
    return key === 'owner' || key === 'caller' || key === 'schedule' || key === 'trigger'
      ? key
      : undefined;
  }
  const kind = key.slice(0, at);
  const name = key.slice(at + 1);
  return kind === 'caller'
    ? { caller: name }
    : kind === 'trigger'
      ? { trigger: name }
      : { schedule: name };
}

// Who's menu: the fixed choices, each Schedule, each Caller, and every named
// Principal the table holds, each after its kind's "Any" choice.
function whoChoices(
  entries: ReadonlyArray<DraftEntry>,
  { schedules, callers }: Pick<PolicyView, 'schedules' | 'callers'>,
) {
  const held = entries.flatMap((entry) =>
    entry.kind === 'rule' ? [whoKey(entry.value.principal)] : [],
  );
  const named = (kind: string) => held.filter((key) => key.startsWith(`${kind}:`));
  const keys = new Set([
    'owner',
    'schedule',
    ...schedules.map(({ id }) => `schedule:${id}`),
    ...named('schedule'),
    'caller',
    ...callers.map((name) => `caller:${name}`),
    ...named('caller'),
    'trigger',
    ...named('trigger'),
    'anyone',
  ]);
  return [...keys].map((key) => ({ value: key, label: whoLabel(principalOf(key), schedules) }));
}

// A Tool choice as the combobox's value: a Tool class or every tool, marked
// with a leading `*` no callable tool name has, or else a tool's name.
const anyTool = '*any';
const classKey = (toolClass: ToolClass) => `*${toolClass}`;
const toolClasses: ReadonlyArray<ToolClass> = ['read', 'reversible-scoped', 'consequential'];

function toolKey(rule: RuleValue): string {
  return rule.tool ?? (rule.toolClass === undefined ? anyTool : classKey(rule.toolClass));
}
function toolColumns(key: string): Pick<RuleValue, 'tool' | 'toolClass'> {
  if (key === anyTool) {
    return {};
  }
  const toolClass = toolClasses.find((item) => classKey(item) === key);
  return toolClass === undefined ? { tool: key } : { toolClass };
}
function toolLabel(key: string): string {
  if (key === anyTool) {
    return 'Any tool';
  }
  const toolClass = toolClasses.find((item) => classKey(item) === key);
  return toolClass === undefined ? key : `${classNames[toolClass]} tools`;
}

function toolGroups(tools: ReadonlyArray<PolicyTool>) {
  const groups = new Map<string, Array<PolicyTool>>();
  for (const tool of tools) {
    const label =
      tool.connection === undefined ? 'Odin’s own tools' : `The ${tool.connection} Connection`;
    groups.set(label, [...(groups.get(label) ?? []), tool]);
  }
  return [...groups];
}

function ToolField({
  rule,
  tools,
  fresh,
  onChange,
}: {
  readonly rule: RuleValue;
  readonly tools: ReadonlyArray<PolicyTool>;
  readonly fresh: boolean;
  readonly onChange: (columns: Pick<RuleValue, 'tool' | 'toolClass'>) => void;
}) {
  const value = toolKey(rule);
  return (
    <Field className="setting">
      <FieldLabel>Tool</FieldLabel>
      <Combobox
        allowCustomValue
        value={value}
        itemToLabel={toolLabel}
        onValueChange={(next, details) => {
          // Typed text names a tool only on Enter: leaving the box puts the rule's tool back.
          if (details.reason === 'input-change' && details.event?.type !== 'keydown') {
            details.cancel();
            return;
          }
          const typed = typeof next === 'string' ? next.trim() : '';
          // Clearing the text leaves the rule's tool as it was until a new one is chosen.
          if (typed !== '') {
            onChange(toolColumns(typed));
          }
        }}
      >
        <div className="tool-box">
          <ComboboxInput className={rule.tool === undefined ? undefined : 'mono'} />
          <ComboboxTrigger aria-label="Show tools" className="tool-trigger">
            <Chevron />
          </ComboboxTrigger>
        </div>
        <ComboboxContent className="menu tool-menu">
          <ComboboxEmpty className="tool-empty">
            {(state) => (state.empty ? `Press Enter to name the tool “${state.query}”.` : null)}
          </ComboboxEmpty>
          <ComboboxList>
            <ComboboxGroup>
              <ComboboxGroupLabel className="menu-group">Tool classes</ComboboxGroupLabel>
              {[anyTool, ...toolClasses.map(classKey)].map((key) => (
                <ComboboxItem key={key} value={key} label={toolLabel(key)}>
                  {toolLabel(key)}
                </ComboboxItem>
              ))}
            </ComboboxGroup>
            {toolGroups(tools).map(([label, group]) => (
              <ComboboxGroup key={label}>
                <ComboboxGroupLabel className="menu-group">{label}</ComboboxGroupLabel>
                {group.map((tool) => (
                  <ComboboxItem key={tool.name} value={tool.name} label={tool.name}>
                    <span className="mono tool-option">{tool.name}</span>
                    <span className="tool-class">{classNames[tool.toolClass]}</span>
                  </ComboboxItem>
                ))}
              </ComboboxGroup>
            ))}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <FieldDescription>
        {toolHint(rule, tools)}
        {fresh && ' Choose a tool, a Tool class, or type any tool’s name.'}
      </FieldDescription>
    </Field>
  );
}

function RuleEditor({
  entry,
  view,
  name,
  refusal,
  policy,
}: {
  readonly entry: DraftEntry & { kind: 'rule' };
  readonly view: PolicyView;
  readonly name: string;
  readonly refusal?: string;
  readonly policy: PolicyState;
}) {
  const { value } = entry;
  const set = (next: RuleValue) => policy.edit(entry.key, next);
  const who = whoChoices(policy.entries, view);
  return (
    <div className="rule-editor">
      <Field className="setting">
        <FieldLabel>Who</FieldLabel>
        <Select
          items={who}
          value={whoKey(value.principal)}
          onValueChange={(key) => {
            if (typeof key === 'string') {
              const { principal: _, ...rest } = value;
              const principal = principalOf(key);
              set(principal === undefined ? rest : { ...rest, principal });
            }
          }}
        >
          <SelectTrigger className="select">
            <SelectValue />
            <Chevron />
          </SelectTrigger>
          <SelectContent className="menu">
            {who.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <ToolField
        rule={value}
        tools={view.tools}
        fresh={entry.origin === null}
        onChange={(columns) => {
          const { tool: _tool, toolClass: _class, ...rest } = value;
          set({ ...rest, ...columns });
        }}
      />
      <Field className="setting outcome-field">
        <FieldLabel>What happens</FieldLabel>
        <RadioGroup
          className="outcomes"
          value={value.outcome ?? null}
          onValueChange={(outcome) => {
            const chosen = outcomes.find((item) => item.value === outcome);
            if (chosen) {
              set({ ...value, outcome: chosen.value });
            }
          }}
        >
          {outcomes.map((outcome) => (
            <Field key={outcome.value} className="outcome">
              <Radio value={outcome.value} className="radio">
                <RadioIndicator className="radio-dot" />
              </Radio>
              <div>
                <FieldLabel className="outcome-label">{outcome.label}</FieldLabel>
                <FieldDescription className="outcome-explain">
                  {value.workspace === undefined
                    ? outcome.explain(name)
                    : workspaceOutcomes[outcome.value]}
                </FieldDescription>
              </div>
            </Field>
          ))}
        </RadioGroup>
      </Field>
      {refusal && <Note kind="alert">{refusal}</Note>}
      <Button className="text-action remove-rule" onClick={() => policy.remove(entry.key)}>
        Remove rule
      </Button>
    </div>
  );
}

function RuleItem({
  entry,
  view,
  name,
  policy,
}: {
  readonly entry: DraftEntry & { kind: 'rule' };
  readonly view: PolicyView;
  readonly name: string;
  readonly policy: PolicyState;
}) {
  const save = policy.save;
  const refusal =
    save?.kind === 'refused' && save.reason === 'rule' && save.key === entry.key
      ? save.error
      : undefined;
  const isOpen = policy.open === entry.key;
  const warning = workspaceWarning(entry.value);
  const marker = refusal ? (
    <span className="rule-marker">
      <Alert />
      Not saved, rule refused
    </span>
  ) : (
    edited(entry) && (
      <span className="rule-marker">
        <Pen />
        {entry.origin === null ? 'New, not saved' : 'Edited, not saved'}
      </span>
    )
  );
  return (
    <Collapsible
      className="rule"
      open={isOpen}
      onOpenChange={(next) => policy.setOpen(next ? entry.key : undefined)}
    >
      <CollapsibleTrigger className="rule-sentence" data-rule={entry.key}>
        <span className="rule-text">
          <span className="sentence">
            <Sentence parts={ruleSentence({ rule: entry.value, schedules: view.schedules })} />
          </span>
          {warning && (
            <span className="rule-marker workspace-warning">
              <Alert />
              <span>{warning}</span>
            </span>
          )}
          {marker}
        </span>
        <Chevron />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <RuleEditor entry={entry} view={view} name={name} refusal={refusal} policy={policy} />
      </CollapsiblePanel>
    </Collapsible>
  );
}

function UnreadableBlock({
  entry,
  onRemove,
  onReplace,
}: {
  readonly entry: UnreadableEntry;
  readonly onRemove: () => void;
  readonly onReplace: () => void;
}) {
  return (
    <section className="unreadable" aria-labelledby={`unreadable-${entry.rule ?? 0}`}>
      <h2 className="unreadable-head" id={`unreadable-${entry.rule ?? 0}`}>
        <Alert />
        {unreadableName(entry)} can’t be read
      </h2>
      <p>{problemSentence(entry.problem)}</p>
      <code className="written">{entry.written}</code>
      <p className="unreadable-effect">
        Until you fix it, calls that would run or go to the Judge ask you first, except reads in
        your chats and Schedules. Direct calls are refused. Denied calls stay denied.
      </p>
      <div className="unreadable-actions">
        <Button className="outline-action" onClick={onRemove}>
          Remove it
        </Button>
        <Button className="text-action" onClick={onReplace}>
          Replace it with a rule
        </Button>
      </div>
    </section>
  );
}

function where(verdict: Verdict, thread: string | undefined) {
  if ('threadId' in verdict) {
    return (
      <Link className="text-link source" to="/chat" search={{ thread: verdict.threadId }}>
        {verdict.threadTitle || 'a Thread'}
      </Link>
    );
  }
  const day = activity(verdict.dueAt);
  const when = day === clock(verdict.dueAt) ? `run at ${day}` : `run on ${day}`;
  return (
    <Link
      className="text-link source"
      to="/chat"
      search={placeSearch(thread, {
        schedule: verdict.scheduleId,
        page: 'run',
        run: verdict.executionId,
      })}
    >
      {`${verdict.scheduleName || 'a Schedule'}, ${when}`}
    </Link>
  );
}

function Verdicts({
  policy,
  thread,
  onMakeRule,
}: {
  readonly policy: PolicyState;
  readonly thread?: string;
  readonly onMakeRule: (tool: string, principal: RuleFor) => void;
}) {
  const { verdicts, verdictsError } = policy;
  return (
    <section className="policy-block" aria-labelledby="verdicts-heading">
      <h2 id="verdicts-heading">Recent verdicts</h2>
      <p className="block-hint">The last 20 calls the Judge read, newest first.</p>
      {verdictsError && !verdicts && <Note kind="alert">{verdictsError}</Note>}
      {!verdicts && !verdictsError && <p className="block-hint">Loading verdicts…</p>}
      {verdicts?.length === 0 && (
        <p className="empty-verdicts">
          No verdicts yet. When the Judge reads a call, its verdict shows here.
        </p>
      )}
      {verdicts && verdicts.length > 0 && (
        <ul className="verdicts" role="list">
          {verdicts.map((verdict) => (
            <li key={`${verdict.at}-${verdict.tool}`} className="verdict">
              {verdict.verdict === 'run' ? <Check /> : <ApprovalGlyph />}
              <div className="verdict-body">
                <p className="verdict-line">
                  <code className="tool-name">{verdict.tool}</code>
                  <strong>{verdict.verdict === 'run' ? 'Let it run' : 'Asked you'}</strong>
                </p>
                <p className="verdict-reason">{verdict.reason}</p>
                <p className="verdict-where">
                  <span className="where-source">
                    <span className="where-in">In </span>
                    {where(verdict, thread)}
                  </span>
                  <span aria-hidden="true" className="where-dot">
                    ·
                  </span>
                  <Button
                    className="text-action make-rule"
                    aria-label={`Make a rule for ${verdict.tool}`}
                    // A returning save replaces the draft, so a rule made now would be lost.
                    disabled={policy.save?.kind === 'pending'}
                    onClick={() => onMakeRule(verdict.tool, verdict.principal)}
                  >
                    Make a rule
                  </Button>
                </p>
              </div>
              <time className="verdict-time" dateTime={verdict.at}>
                {activity(verdict.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SaveBar({ policy }: { readonly policy: PolicyState }) {
  const { draft, save } = policy;
  if (save?.kind === 'pending') {
    return (
      <div className="save-bar">
        <Button className="solid checking" disabled>
          <Progress />
          Saving…
        </Button>
      </div>
    );
  }
  if (!draft) {
    return null;
  }
  const blocked = blockedReason(draft);
  return (
    <div className="save-bar">
      <Button
        className="solid save"
        disabled={draft.stale || blocked !== undefined}
        data-agent-confirm="Save Policy"
        onClick={() => void policy.saveDraft()}
      >
        Save
      </Button>
      <Button className="text-action" onClick={policy.discard}>
        Discard
      </Button>
      {blocked && !draft.stale && <span className="blocked">{blocked}</span>}
    </div>
  );
}

/** A request to open a new rule, carried in the page's address by a fold's link. */
export interface RuleRequest {
  readonly tool: string;
  readonly principal: RuleFor;
}

interface PageProps {
  readonly policy: PolicyState;
  readonly phone: boolean;
  readonly thread?: string;
  /** The Agent's name. */
  readonly name: string;
  readonly request?: RuleRequest;
  /** Clears the request from the address once its rule is open. */
  readonly onRequestOpened?: () => void;
}

/** The Policy page in Settings (apps/odin/DESIGN.md, "Policy"). */
export function PolicyPage({ policy, phone, thread, name, request, onRequestOpened }: PageProps) {
  const { view, loadError, entries, draft, save, loadVerdicts } = policy;
  const focusRule = useRef<string | undefined>(undefined);
  const opened = useRef<string | undefined>(undefined);
  const pending = save?.kind === 'pending';
  const fields = useFocusAfterSave(pending);
  useEffect(() => loadVerdicts(), [loadVerdicts]);

  function makeRule(tool: string, principal: RuleFor) {
    focusRule.current = policy.makeRule(tool, principal);
  }
  const requestKey = request && JSON.stringify(request);
  const openRequest = useEffectEvent(() => {
    if (request) {
      makeRule(request.tool, request.principal);
      onRequestOpened?.();
    }
  });
  // A pending save replaces the draft when it returns, so a request waits for it.
  const ready = view !== undefined && !pending;
  useEffect(() => {
    if (requestKey === undefined) {
      opened.current = undefined;
      return;
    }
    if (ready && opened.current !== requestKey) {
      opened.current = requestKey;
      openRequest();
    }
  }, [requestKey, ready]);
  useLayoutEffect(() => {
    const key = focusRule.current;
    if (key === undefined) {
      return;
    }
    const trigger = document.querySelector<HTMLElement>(`[data-rule="${key}"]`);
    if (trigger) {
      focusRule.current = undefined;
      trigger.scrollIntoView?.({ block: 'center' });
      trigger.focus({ preventScroll: true });
    }
  });

  const rules = entries.filter((entry) => entry.kind === 'rule');
  const hasWorkspace = rules.some(({ value }) => value.workspace !== undefined);
  const kept = entries.filter((entry) => entry.kind === 'unreadable' && !entry.removed);
  const removed = entries.filter((entry) => entry.kind === 'unreadable' && entry.removed);
  const refusal = save?.kind === 'refused' ? save : undefined;
  return (
    <div className="reading">
      <div className="column settings-page policy-page">
        {phone && (
          <Link className="text-action back-link" to="/chat" search={{ thread, settings: 'index' }}>
            <Back />
            Settings
          </Link>
        )}
        <h1>Policy</h1>
        <p className="section-line">
          What {name} may do without asking you.
          {!hasWorkspace && ' Where rules overlap, the most specific one decides.'}
        </p>
        {loadError && !view && (
          <div className="load-error">
            <Note kind="alert">{loadError}</Note>
            <Button className="outline-action" onClick={policy.reload}>
              Try again
            </Button>
          </div>
        )}
        {!view && !loadError && <p className="block-hint loading-policy">Loading the Policy…</p>}
        {view && (
          <fieldset ref={fields} className="policy-fields" disabled={pending}>
            {removed.map(
              (entry) =>
                entry.kind === 'unreadable' && (
                  <div key={entry.key} className="going">
                    <Pen />
                    <span>{unreadableName(entry.entry)} goes when you save.</span>
                    <Button className="text-action" onClick={() => policy.restore(entry.key)}>
                      Undo
                    </Button>
                  </div>
                ),
            )}
            {kept.map(
              (entry) =>
                entry.kind === 'unreadable' && (
                  <UnreadableBlock
                    key={entry.key}
                    entry={entry.entry}
                    onRemove={() => policy.remove(entry.key)}
                    onReplace={() => {
                      focusRule.current = policy.replace(entry.key);
                    }}
                  />
                ),
            )}
            <section className="policy-block rules-block" aria-labelledby="rules-heading">
              <h2 id="rules-heading">Rules</h2>
              {rules.length === 0 && (
                <p className="empty-rules">
                  No rules yet, so the defaults below decide every call.
                </p>
              )}
              <div className="rules">
                {rules.map(
                  (entry) =>
                    entry.kind === 'rule' && (
                      <RuleItem
                        key={entry.key}
                        entry={entry}
                        view={view}
                        name={name}
                        policy={policy}
                      />
                    ),
                )}
              </div>
              {/* Focus moves here after a save. The fieldset disables it natively
                  while saving; without its own disabled attribute, which the Button
                  drops a moment after the fieldset, it takes focus at once. */}
              <Button
                className="text-action add-rule"
                focusableWhenDisabled
                onClick={() => {
                  focusRule.current = policy.add();
                }}
              >
                <Plus />
                Add a rule
              </Button>
            </section>
          </fieldset>
        )}
        {refusal?.reason === 'stale' && draft && (
          <Note kind="alert">
            Not saved. Another device saved the Policy after you opened it, and its rules are in
            force. Note your changes, choose Discard to load its rules, then make them again.
          </Note>
        )}
        {refusal && refusal.reason !== 'stale' && refusal.key === undefined && draft && (
          <Note kind="alert">{refusal.error}</Note>
        )}
        {save?.kind === 'saved' && !draft && (
          <Note kind="done">
            Saved at {clock(save.at)}. The next tool call follows these rules.
          </Note>
        )}
        {view && <SaveBar policy={policy} />}
        {view && (
          <section className="policy-block defaults-block" aria-labelledby="defaults-heading">
            <h2 id="defaults-heading">{hasWorkspace ? 'Defaults' : 'When no rule matches'}</h2>
            <p className="block-hint">
              {hasWorkspace
                ? 'When no rule without a Workspace matches, Odin starts with these defaults. Workspace rules can only make them stricter.'
                : 'Odin’s defaults decide. Any rule above outranks them, and they can’t be edited.'}
            </p>
            <ul className="default-sentences" role="list">
              {defaultSentences(view.defaults).map((sentence) => (
                <li key={sentence}>{sentence}</li>
              ))}
            </ul>
          </section>
        )}
        <Verdicts policy={policy} thread={thread} onMakeRule={makeRule} />
      </div>
    </div>
  );
}
