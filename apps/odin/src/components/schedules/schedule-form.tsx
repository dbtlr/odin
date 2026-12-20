import { isTimeZone, ruleProblem } from '@odin/core/schedules/rules';
import type { CalendarDays, ScheduleRule } from '@odin/core/schedules/rules';
import { Button } from '@ui-sdk/react/button';
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { Textarea } from '@ui-sdk/react/textarea';
import { Option, Schema } from 'effect';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { ScheduleDraft, ScheduleView } from '../../schedule-api.ts';
import { TopicIcon } from '../chat/topic-icon.tsx';
import { explanation } from '../chat/use-threads.ts';
import { Note } from '../settings/note.tsx';
import { accessSummary, draftOf, ruleLabel, toolTitle } from './format.ts';
import type { ScheduleFrom } from './place.ts';
import {
  daysChoiceOf,
  daysChoices,
  daysFor,
  intervalPresets,
  isPreset,
  ordinalChoices,
  parseMinutes,
  parseMonthDays,
  parseTimes,
  weekdayNames,
} from './timing.ts';
import type { PageContext } from './schedule-pages.tsx';
import { BackTo, PlaceLink } from './schedule-pages.tsx';
import { ToolName } from './tool-name.tsx';
import { changeSchedule } from './use-schedules.ts';

// New Schedule, Edit Schedule, and the pages they open: When to run, Access
// and the approved action (DESIGN.md, "Editing"). A page opened from a form
// changes that form's draft; Access opened from a Schedule's page saves at
// once, because the owner's own choice needs no other confirmation.

/** Where a new Schedule reports. */
export type DestinationChoice =
  | { readonly kind: 'dedicated' }
  | { readonly kind: 'thread'; readonly threadId: string };

/** A Schedule being made or changed, with where it reports. */
export interface Draft {
  readonly draft: ScheduleDraft;
  readonly destination: DestinationChoice;
  /** The revision a saved Schedule was read at, so a change made since refuses the save. */
  readonly revision?: string;
}

/** The drafts on the page, by Schedule id, or `new` for New Schedule. */
export interface Drafts {
  readonly get: (key: string) => Draft | undefined;
  readonly set: (key: string, draft: Draft | undefined) => void;
}

/** The draft a saved Schedule starts from. */
export const savedDraft = (schedule: ScheduleView): Draft => ({
  draft: draftOf(schedule),
  destination: { kind: 'thread', threadId: schedule.definition.destination },
  revision: schedule.revision,
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A fixed action's arguments: one JSON object. */
const decodeArguments = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

function Chevron() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" className="chevron">
      <path
        d="m3.5 6 4.5 4.5L12.5 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A labelled Select over fixed choices. */
function Choice<T extends string>({
  label,
  value,
  choices,
  onChange,
  hint,
  className,
}: {
  readonly label: string;
  readonly value: T;
  readonly choices: ReadonlyArray<readonly [T, string]>;
  readonly onChange: (value: T) => void;
  readonly hint?: ReactNode;
  readonly className?: string;
}) {
  return (
    <Field className={`setting ${className ?? ''}`}>
      <FieldLabel>{label}</FieldLabel>
      <Select
        items={choices.map(([key, text]) => ({ value: key, label: text }))}
        value={value}
        onValueChange={(next) => {
          if (next) {
            onChange(next);
          }
        }}
      >
        <SelectTrigger className="select">
          <SelectValue />
          <Chevron />
        </SelectTrigger>
        <SelectContent className="menu">
          {choices.map(([key, text]) => (
            <SelectItem key={key} value={key}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}

/** A field that opens a page: the field's look, its value with a glyph, and a forward chevron. */
function NavField({
  context,
  label,
  place,
  glyph,
  children,
}: {
  readonly context: PageContext;
  readonly label: string;
  readonly place: Parameters<typeof PlaceLink>[0]['place'];
  readonly glyph?: Parameters<typeof TopicIcon>[0]['name'];
  readonly children: ReactNode;
}) {
  return (
    <div className="setting nav-field">
      <span className="nav-label">{label}</span>
      <PlaceLink context={context} place={place} className="select nav-select">
        {glyph && <TopicIcon name={glyph} />}
        <span>{children}</span>
        <TopicIcon name="chevron" />
      </PlaceLink>
    </div>
  );
}

/** A checkbox row: a 20px box and its label, with an optional hint under the label. */
function Check({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  readonly label: ReactNode;
  readonly hint?: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
}) {
  return (
    <Field className="check-row">
      <Checkbox
        className="check-box"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      >
        <CheckboxIndicator className="check-tick">
          <svg aria-hidden="true" viewBox="0 0 20 20" width="14" height="14">
            <path
              d="m4.5 10.5 3.5 3.5 7.5-8"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </CheckboxIndicator>
      </Checkbox>
      <span className="check-text">
        <FieldLabel>{label}</FieldLabel>
        {hint && <FieldDescription>{hint}</FieldDescription>}
      </span>
    </Field>
  );
}

/** Save and Discard, or the form's own action, with the refusal under them. */
function SaveBar({
  label,
  shown,
  pending,
  blocked = false,
  save,
  discard,
  error,
}: {
  readonly label: string;
  readonly shown: boolean;
  readonly pending: boolean;
  /** Holds the primary action while an entry cannot be saved; Discard stays live. */
  readonly blocked?: boolean;
  readonly save: () => void;
  readonly discard: () => void;
  readonly error?: string;
}) {
  return (
    <>
      {error && <Note kind="alert">{error}</Note>}
      {shown && (
        <div className="save-bar">
          <Button className="solid save" disabled={pending || blocked} onClick={save}>
            {pending ? 'Saving…' : label}
          </Button>
          <Button className="text-action" disabled={pending} onClick={discard}>
            Discard
          </Button>
        </div>
      )}
    </>
  );
}

/** Saves a draft: creates a new Schedule, or edits a saved one against the revision it read. */
async function saveDraft(key: string, value: Draft, schedule: ScheduleView | undefined) {
  if (schedule === undefined) {
    return changeSchedule({ action: 'create', draft: value.draft, destination: value.destination });
  }
  return changeSchedule({
    action: 'edit',
    scheduleId: key,
    revision: value.revision ?? schedule.revision,
    draft: value.draft,
    destination:
      value.destination.kind === 'thread'
        ? value.destination.threadId
        : schedule.definition.destination,
  });
}

/** New Schedule or Edit Schedule. */
export function ScheduleForm({
  context,
  drafts,
  schedule,
}: {
  readonly context: PageContext;
  readonly drafts: Drafts;
  /** The Schedule being edited; none for New Schedule. */
  readonly schedule?: ScheduleView;
}) {
  const key = schedule?.id ?? 'new';
  const saved = schedule && savedDraft(schedule);
  const value = drafts.get(key) ??
    saved ?? { draft: newDraftFor(), destination: { kind: 'dedicated' as const } };
  const { draft } = value;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const edited = saved === undefined || !same(value, saved);
  const from: ScheduleFrom = schedule ? 'edit' : 'new';
  const update = (next: Partial<ScheduleDraft>, destination = value.destination) => {
    setError(undefined);
    drafts.set(key, { ...value, draft: { ...draft, ...next }, destination });
  };
  const { catalog, threads } = context.data;
  const name = context.name;
  async function save() {
    setPending(true);
    setError(undefined);
    try {
      const result = await saveDraft(key, value, schedule);
      drafts.set(key, undefined);
      context.refresh();
      context.go({ schedule: 'schedule' in result ? result.schedule.id : undefined });
    } catch (error_) {
      setError(explanation(error_));
    } finally {
      setPending(false);
    }
  }
  const destinations: Array<readonly [string, string]> = [
    ...(schedule ? [] : [['dedicated', 'New dedicated Thread'] as const]),
    ...threads.map(({ threadId, title }) => [threadId, title || 'Untitled Thread'] as const),
  ];
  if (schedule && !destinations.some(([id]) => id === schedule.definition.destination)) {
    destinations.unshift([schedule.definition.destination, schedule.destinationTitle]);
  }
  const destination =
    value.destination.kind === 'dedicated' ? 'dedicated' : value.destination.threadId;
  const work = draft.work;
  const actionTools = catalog.filter((tool) => tool.connection !== undefined);
  return (
    <div className="column settings-page schedule-page">
      {schedule ? (
        <BackTo
          context={context}
          place={{ schedule: schedule.id }}
          label={schedule.definition.name}
        />
      ) : (
        context.phone && <BackTo context={context} place={{}} label="Schedules" />
      )}
      <h1>{schedule ? 'Edit Schedule' : 'New Schedule'}</h1>
      <fieldset className="fields" disabled={pending}>
        <Field className="setting">
          <FieldLabel>Name</FieldLabel>
          <Input value={draft.name} onValueChange={(text) => update({ name: text })} />
        </Field>
        <Choice
          label="Work"
          value={work.kind}
          choices={[
            ['agent', `Ask ${name}`],
            ['action', 'Run an approved action'],
          ]}
          onChange={(kind) =>
            update(
              kind === 'agent'
                ? { work: { kind: 'agent' }, approval: null }
                : {
                    work: {
                      kind: 'action',
                      action: { tool: actionTools[0]?.name ?? '', arguments: {} },
                      report: 'direct',
                    },
                    access: noAccess,
                  },
            )
          }
        />
        {work.kind === 'agent' && (
          <Field className="setting wide">
            <FieldLabel>Instructions</FieldLabel>
            <Textarea
              autoResize
              rows={3}
              value={draft.instructions}
              onValueChange={(text) => update({ instructions: text })}
            />
          </Field>
        )}
        {work.kind === 'action' && (
          <>
            <NavField
              context={context}
              label="Approved action"
              place={{ schedule: schedule?.id, page: 'action', from }}
              glyph="diamond"
            >
              {toolTitle(catalog, work.action.tool)}
              {draft.approval !== null
                ? `, version ${draft.approval.version}`
                : ', not approved in advance'}
            </NavField>
            <Choice
              label="Report by"
              value={work.report}
              choices={[
                ['direct', 'Posting the tool result'],
                ['agent', `${name} reading the result`],
              ]}
              onChange={(report) =>
                update({
                  work: { ...work, report },
                  ...(report === 'direct' && { access: noAccess }),
                })
              }
            />
            {work.report === 'agent' && (
              <Field className="setting wide">
                <FieldLabel>Instructions</FieldLabel>
                <Textarea
                  autoResize
                  rows={3}
                  value={draft.instructions}
                  onValueChange={(text) => update({ instructions: text })}
                />
              </Field>
            )}
          </>
        )}
        <NavField
          context={context}
          label="When"
          place={{ schedule: schedule?.id, page: 'timing', from }}
          glyph={draft.rule.kind === 'interval' ? 'clock' : 'calendar'}
        >
          {ruleLabel(draft.rule)}
        </NavField>
        <Choice
          label="Destination"
          value={destination}
          choices={destinations}
          hint={
            schedule && destination !== schedule.definition.destination && draft.access.history
              ? 'Moving to another Thread turns off Thread history. Reports already on their way keep their Thread.'
              : schedule && destination !== schedule.definition.destination
                ? 'Reports already on their way keep their Thread.'
                : undefined
          }
          onChange={(next) =>
            update(
              // A move turns history off; the new Thread needs its own opt-in.
              next !== destination ? { access: { ...draft.access, history: false } } : {},
              next === 'dedicated' ? { kind: 'dedicated' } : { kind: 'thread', threadId: next },
            )
          }
        />
        <Choice
          label="Post"
          value={draft.reporting}
          choices={[
            ['every-result', 'Every result'],
            ['findings-and-failures', 'Findings and failures only'],
          ]}
          hint={
            draft.reporting === 'findings-and-failures'
              ? 'Unclear results are always posted.'
              : undefined
          }
          onChange={(reporting) => update({ reporting })}
        />
        <NavField
          context={context}
          label="Access"
          place={{ schedule: schedule?.id, page: 'access', from }}
          glyph="lock"
        >
          {accessSummary(draft)}
        </NavField>
      </fieldset>
      <SaveBar
        label={schedule ? 'Save' : 'Create Schedule'}
        shown={edited}
        pending={pending}
        save={() => void save()}
        discard={() => {
          drafts.set(key, undefined);
          setError(undefined);
          if (!schedule) {
            context.go({});
          }
        }}
        error={error}
      />
    </div>
  );
}

/** A new Schedule's draft, counting from now. */
function newDraftFor(): ScheduleDraft {
  return {
    name: '',
    instructions: '',
    rule: { kind: 'interval', minutes: 60, from: new Date().toISOString() },
    work: { kind: 'agent' },
    reporting: 'every-result',
    maxActive: 1,
    missed: 'latest',
    access: noAccess,
    approval: null,
  };
}

/** No grants: what a direct report gives the Agent, which does not run. */
const noAccess = { tools: [], history: false, memory: false, ownExecutions: false };

/** The draft a sub-page edits, and how its Apply lands: in the form, or saved at once. */
function useSubDraft(
  context: PageContext,
  drafts: Drafts,
  schedule: ScheduleView | undefined,
  from: ScheduleFrom | undefined,
) {
  const key = schedule?.id ?? 'new';
  // Read once, so a refresh never moves the revision under the draft. Opened
  // from a Schedule's page, it starts from the saved Schedule, not a form's draft.
  const [base] = useState(
    (): Draft =>
      (from !== undefined && drafts.get(key)) ||
      (schedule
        ? savedDraft(schedule)
        : { draft: newDraftFor(), destination: { kind: 'dedicated' } }),
  );
  const [local, setLocal] = useState(base.draft);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const back =
    from === undefined
      ? { schedule: schedule?.id }
      : { schedule: schedule?.id, page: from === 'new' ? ('new' as const) : ('edit' as const) };
  async function apply() {
    const next = { ...base, draft: local };
    if (from !== undefined || schedule === undefined) {
      drafts.set(key, next);
      context.go(back);
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      await saveDraft(key, next, schedule);
      context.refresh();
      context.go(back);
    } catch (error_) {
      setError(explanation(error_));
    } finally {
      setPending(false);
    }
  }
  return {
    draft: local,
    set: (next: Partial<ScheduleDraft>) => {
      setError(undefined);
      setLocal((old) => ({ ...old, ...next }));
    },
    edited: !same(local, base.draft),
    pending,
    error,
    apply: () => void apply(),
    discard: () => {
      setLocal(base.draft);
      context.go(back);
    },
    back,
    backLabel:
      from === 'edit'
        ? 'Edit Schedule'
        : from === 'new'
          ? 'New Schedule'
          : (schedule?.definition.name ?? 'Schedules'),
  };
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The rule a Repeat choice starts from, keeping the time zone and times it can. */
function ruleFor(kind: ScheduleRule['kind'], current: ScheduleRule): ScheduleRule {
  const timeZone = current.kind === 'interval' ? browserZone() : current.timeZone;
  const at = current.kind === 'calendar' ? current.at : ['07:00'];
  switch (kind) {
    case 'interval':
      return current.kind === 'interval'
        ? current
        : { kind: 'interval', minutes: 60, from: new Date().toISOString() };
    case 'calendar':
      return current.kind === 'calendar'
        ? current
        : { kind: 'calendar', timeZone, at, on: { kind: 'daily' } };
    case 'cron':
      return current.kind === 'cron'
        ? current
        : { kind: 'cron', expression: '0 7 * * *', timeZone };
  }
}

/** A text entry and the sentence that refuses it, if it cannot be saved. */
function TextEntry({
  label,
  value,
  onChange,
  error,
  hint,
  className,
  mono = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly error?: string;
  readonly hint: string;
  readonly className?: string;
  readonly mono?: boolean;
}) {
  return (
    <Field className={`setting ${className ?? ''}`} invalid={error ? true : undefined}>
      <FieldLabel>{label}</FieldLabel>
      <Input className={mono ? 'mono' : undefined} value={value} onValueChange={onChange} />
      <FieldDescription>{hint}</FieldDescription>
      {error && <Note kind="alert">{error}</Note>}
    </Field>
  );
}

/** What the owner has typed into When to run's text entries, kept as typed. */
interface TimingTexts {
  readonly minutes: string;
  readonly times: string;
  readonly monthDays: string;
}

function textsOf(rule: ScheduleRule): TimingTexts {
  return {
    minutes: rule.kind === 'interval' ? String(rule.minutes) : '60',
    times: rule.kind === 'calendar' ? rule.at.join(', ') : '07:00',
    monthDays:
      rule.kind === 'calendar' && rule.on.kind === 'month-days' ? rule.on.days.join(', ') : '1',
  };
}

/**
 * When to run: the rule, the active limit and missed firings. Every rule the
 * store supports reads back as itself. A text entry that cannot be saved
 * keeps its text, says how to write it, and holds Apply until it reads.
 */
export function TimingPage({
  context,
  drafts,
  schedule,
  from,
}: {
  readonly context: PageContext;
  readonly drafts: Drafts;
  readonly schedule?: ScheduleView;
  readonly from?: ScheduleFrom;
}) {
  const sub = useSubDraft(context, drafts, schedule, from);
  const { rule } = sub.draft;
  const [texts, setTexts] = useState(() => textsOf(rule));
  const [custom, setCustom] = useState(() => rule.kind === 'interval' && !isPreset(rule.minutes));
  const minutes = parseMinutes(texts.minutes);
  const times = parseTimes(texts.times);
  const monthDays = parseMonthDays(texts.monthDays);
  // Chosen weekdays stays chosen once picked, even while its checks match a preset.
  const [pickedChosen, setPickedChosen] = useState(false);
  const calendar = rule.kind === 'calendar' ? rule : undefined;
  const choice = calendar
    ? pickedChosen && calendar.on.kind === 'weekdays'
      ? 'chosen'
      : daysChoiceOf(calendar.on)
    : 'daily';
  // Validate cron against UTC when the zone is invalid so both fields can show errors.
  const badZone = rule.kind !== 'interval' && !isTimeZone(rule.timeZone);
  const errors = {
    cron:
      (rule.kind === 'cron' && ruleProblem(badZone ? { ...rule, timeZone: 'UTC' } : rule)) ||
      undefined,
    timeZone: (badZone && ruleProblem(rule)) || undefined,
    minutes: rule.kind === 'interval' && custom && !minutes.ok ? minutes.error : undefined,
    times: calendar && !times.ok ? times.error : undefined,
    monthDays: choice === 'month-days' && !monthDays.ok ? monthDays.error : undefined,
    weekdays:
      calendar?.on.kind === 'weekdays' && calendar.on.days.length === 0
        ? 'Choose at least one weekday.'
        : undefined,
  };
  const blocked = Object.values(errors).some((error) => error !== undefined);
  /** Records typed text, and the rule it reads as when it can be saved. */
  function type(next: Partial<TimingTexts>, apply?: (current: ScheduleRule) => ScheduleRule) {
    setTexts((old) => ({ ...old, ...next }));
    if (apply) {
      sub.set({ rule: apply(rule) });
    } else {
      sub.set({});
    }
  }
  const onDays = (on: CalendarDays) => calendar && sub.set({ rule: { ...calendar, on } });
  const nth = calendar?.on.kind === 'nth-weekday' ? calendar.on : undefined;
  const chosenDays = calendar?.on.kind === 'weekdays' ? calendar.on.days : [];
  return (
    <div className="column settings-page schedule-page">
      <BackTo context={context} place={sub.back} label={sub.backLabel} />
      <h1>When to run</h1>
      {schedule?.nextFiring && (
        <p className="section-line">
          Next run{' '}
          {new Date(schedule.nextFiring).toLocaleString('en-GB', {
            weekday: 'long',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </p>
      )}
      <fieldset className="fields" disabled={sub.pending}>
        <Choice
          label="Repeat"
          value={rule.kind}
          choices={[
            ['interval', 'Fixed interval'],
            ['calendar', 'Calendar'],
            ['cron', 'Cron expression'],
          ]}
          hint="Choose a fixed interval, calendar rule or cron expression."
          onChange={(kind) => {
            const next = ruleFor(kind, rule);
            setTexts(textsOf(next));
            setCustom(next.kind === 'interval' && !isPreset(next.minutes));
            setPickedChosen(false);
            sub.set({ rule: next });
          }}
        />
        {rule.kind === 'interval' && (
          <>
            <Choice
              label="Every"
              value={custom ? 'custom' : String(rule.minutes)}
              choices={[...intervalPresets, ['custom', 'Custom']]}
              hint="Measured in elapsed time, so clock changes never move it."
              onChange={(chosen) => {
                if (chosen === 'custom') {
                  setCustom(true);
                  setTexts((old) => ({ ...old, minutes: String(rule.minutes) }));
                  return;
                }
                setCustom(false);
                type({ minutes: chosen }, () => ({ ...rule, minutes: Number(chosen) }));
              }}
            />
            {custom && (
              <TextEntry
                label="Minutes"
                className="narrow"
                value={texts.minutes}
                error={errors.minutes}
                hint="A whole number of minutes, such as 90."
                onChange={(text) => {
                  const read = parseMinutes(text);
                  type(
                    { minutes: text },
                    read.ok ? () => ({ ...rule, minutes: read.value }) : undefined,
                  );
                }}
              />
            )}
          </>
        )}
        {calendar && (
          <>
            <Choice
              label="Days"
              value={choice}
              choices={daysChoices}
              onChange={(next) => {
                const on = daysFor(next, calendar.on);
                setPickedChosen(next === 'chosen');
                if (on.kind === 'month-days') {
                  setTexts((old) => ({ ...old, monthDays: on.days.join(', ') }));
                }
                onDays(on);
              }}
            />
            {choice === 'chosen' && (
              <div className="access-group weekday-group" role="group" aria-label="Weekdays">
                {weekdayNames.map((weekday, index) => (
                  <Check
                    key={weekday}
                    label={weekday}
                    checked={chosenDays.includes(index + 1)}
                    onChange={(on) =>
                      onDays({
                        kind: 'weekdays',
                        days: (on
                          ? [...chosenDays, index + 1]
                          : chosenDays.filter((day) => day !== index + 1)
                        ).toSorted((a, b) => a - b),
                      })
                    }
                  />
                ))}
                {errors.weekdays && <Note kind="alert">{errors.weekdays}</Note>}
              </div>
            )}
            {choice === 'month-days' && (
              <TextEntry
                label="Days of the month"
                value={texts.monthDays}
                error={errors.monthDays}
                hint="Days from 1 to 31, separated by commas. A month without the day skips it."
                onChange={(text) => {
                  const read = parseMonthDays(text);
                  setTexts((old) => ({ ...old, monthDays: text }));
                  if (read.ok) {
                    onDays({ kind: 'month-days', days: [...read.value] });
                  } else {
                    sub.set({});
                  }
                }}
              />
            )}
            {nth && (
              <div className="nth-fields">
                <Choice
                  label="Which"
                  className="narrow"
                  value={String(nth.n)}
                  choices={ordinalChoices}
                  onChange={(n) => onDays({ ...nth, n: Number(n) })}
                />
                <Choice
                  label="Weekday"
                  value={String(nth.weekday)}
                  choices={weekdayNames.map((name, index) => [String(index + 1), name] as const)}
                  onChange={(weekday) => onDays({ ...nth, weekday: Number(weekday) })}
                />
              </div>
            )}
            <TextEntry
              label="Times"
              value={texts.times}
              error={errors.times}
              hint="24-hour times, separated by commas, such as 07:00, 12:30."
              onChange={(text) => {
                const read = parseTimes(text);
                type(
                  { times: text },
                  read.ok && calendar ? () => ({ ...calendar, at: [...read.value] }) : undefined,
                );
              }}
            />
          </>
        )}
        {rule.kind === 'cron' && (
          <TextEntry
            label="Cron expression"
            mono
            value={rule.expression}
            error={errors.cron}
            hint="Minute, hour, day of month, month and day of week."
            onChange={(expression) => sub.set({ rule: { ...rule, expression } })}
          />
        )}
        {rule.kind !== 'interval' && (
          <TextEntry
            label="Time zone"
            value={rule.timeZone}
            error={errors.timeZone}
            hint="A time the clock skips never runs; a repeated time runs once."
            onChange={(timeZone) => sub.set({ rule: { ...rule, timeZone } })}
          />
        )}
        <Choice
          label="Maximum active runs"
          className="narrow"
          value={String(sub.draft.maxActive)}
          choices={Array.from(
            { length: 20 },
            (_, index) => [String(index + 1), String(index + 1)] as const,
          )}
          hint="Runs waiting for Approval still count."
          onChange={(count) => sub.set({ maxActive: Number(count) })}
        />
        <Choice
          label="Missed runs"
          value={sub.draft.missed}
          choices={[
            ['latest', 'Run the latest only'],
            ['skip', 'Skip them'],
            ['replay', 'Run each in order'],
          ]}
          hint="Applies after downtime or at the active run limit."
          onChange={(missed) => sub.set({ missed })}
        />
      </fieldset>
      <SaveBar
        label="Apply timing"
        shown={sub.edited || blocked}
        pending={sub.pending}
        blocked={blocked}
        save={sub.apply}
        discard={sub.discard}
        error={sub.error}
      />
    </div>
  );
}

/** Access: what the Agent may use for this Schedule, and its approved action. */
export function AccessPage({
  context,
  drafts,
  schedule,
  from,
}: {
  readonly context: PageContext;
  readonly drafts: Drafts;
  readonly schedule?: ScheduleView;
  readonly from?: ScheduleFrom;
}) {
  const sub = useSubDraft(context, drafts, schedule, from);
  const { draft } = sub;
  const { work, access } = draft;
  const label = draft.name || 'this Schedule';
  const name = context.name;
  const agentWorks = work.kind === 'agent' || work.report === 'agent';
  const tools = context.data.catalog.filter((tool) => tool.connection !== undefined);
  const setAccess = (next: Partial<typeof access>) => sub.set({ access: { ...access, ...next } });
  return (
    <div className="column settings-page schedule-page">
      <BackTo context={context} place={sub.back} label={sub.backLabel} />
      <h1>Access</h1>
      <p className="section-line">
        {agentWorks
          ? `Choose what ${name} can use for ${label}.`
          : `These permissions belong only to ${label}.`}
      </p>
      <fieldset className="fields access-fields" disabled={sub.pending}>
        {work.kind === 'action' && (
          <div className="access-group">
            <h2>Approved action</h2>
            <PlaceLink
              context={context}
              place={{ schedule: schedule?.id, page: 'action', from }}
              className="action-row"
            >
              <span>
                <strong>{toolTitle(context.data.catalog, work.action.tool)}</strong>
                <small>
                  <TopicIcon name="diamond" />
                  {draft.approval === null
                    ? 'Not approved in advance'
                    : `Once per firing, version ${draft.approval.version}`}
                </small>
              </span>
              <TopicIcon name="chevron" />
            </PlaceLink>
            {!agentWorks && (
              <p className="section-line">
                This Schedule posts the tool result directly. No Agent runs.
              </p>
            )}
          </div>
        )}
        {agentWorks && (
          <>
            <div className="access-group">
              <h2>Tools for {name}</h2>
              {tools.length === 0 && (
                <p className="section-line">No Connection lists a tool yet.</p>
              )}
              {tools.map((tool) => (
                <Check
                  key={tool.name}
                  label={<ToolName name={tool.name} title={tool.title} />}
                  checked={access.tools.includes(tool.name)}
                  onChange={(on) =>
                    setAccess({
                      tools: on
                        ? [...access.tools, tool.name]
                        : access.tools.filter((each) => each !== tool.name),
                    })
                  }
                />
              ))}
            </div>
            <div className="access-group">
              <h2>Context for {name}</h2>
              <Check
                label="Destination Thread history"
                hint="Moving to another Thread turns off this access."
                checked={access.history}
                onChange={(history) => setAccess({ history })}
              />
              <Check
                label="Shared memory"
                checked={access.memory}
                onChange={(memory) => setAccess({ memory })}
              />
              <Check
                label={`Previous ${draft.name || 'Schedule'} runs`}
                checked={access.ownExecutions}
                onChange={(ownExecutions) => setAccess({ ownExecutions })}
              />
            </div>
          </>
        )}
      </fieldset>
      <SaveBar
        label="Apply access"
        shown={sub.edited}
        pending={sub.pending}
        save={sub.apply}
        discard={sub.discard}
        error={sub.error}
      />
    </div>
  );
}

/** The approved action: its tool, its complete arguments, and advance approval at the tool's version. */
export function ActionPage({
  context,
  drafts,
  schedule,
  from,
}: {
  readonly context: PageContext;
  readonly drafts: Drafts;
  readonly schedule?: ScheduleView;
  readonly from?: ScheduleFrom;
}) {
  const sub = useSubDraft(context, drafts, schedule, from);
  const { draft } = sub;
  const work =
    draft.work.kind === 'action'
      ? draft.work
      : { kind: 'action' as const, action: { tool: '', arguments: {} }, report: 'direct' as const };
  const tools = context.data.catalog.filter((tool) => tool.connection !== undefined);
  const tool = tools.find((each) => each.name === work.action.tool);
  const approved = draft.approval !== null && draft.approval.version === tool?.version;
  const [text, setText] = useState(JSON.stringify(work.action.arguments, null, 2));
  const [argumentsError, setArgumentsError] = useState<string>();
  const setWork = (action: typeof work.action, approval = draft.approval) =>
    sub.set({ work: { ...work, action }, approval });
  return (
    <div className="column settings-page schedule-page">
      <BackTo context={context} place={sub.back} label={sub.backLabel} />
      <h1>Approved action</h1>
      <p className="section-line">
        The scheduler runs this exact call once per firing. It is never one of {context.name}’s
        tools.
      </p>
      <fieldset className="fields" disabled={sub.pending}>
        <Choice
          label="Tool"
          value={work.action.tool}
          choices={tools.map((each) => [each.name, each.title ?? each.name] as const)}
          hint={<span className="mono">{work.action.tool}</span>}
          onChange={(name) => setWork({ ...work.action, tool: name }, null)}
        />
        <Field className="setting wide" invalid={argumentsError ? true : undefined}>
          <FieldLabel>Arguments</FieldLabel>
          <Textarea
            className="mono"
            autoResize
            rows={3}
            value={text}
            onValueChange={(next) => {
              setText(next);
              const parsed = decodeArguments(next.trim() === '' ? '{}' : next);
              if (Option.isSome(parsed)) {
                setArgumentsError(undefined);
                setWork({ ...work.action, arguments: parsed.value }, null);
              } else {
                setArgumentsError(
                  'Write the arguments as one JSON object, such as {"volume": "cache"}.',
                );
              }
            }}
          />
          <FieldDescription>
            The complete arguments. Changing them needs fresh approval.
          </FieldDescription>
          {argumentsError && <Note kind="alert">{argumentsError}</Note>}
        </Field>
        <div className="access-group">
          <Check
            label={
              tool?.version
                ? `Approve this exact call in advance, version ${tool.version}`
                : 'Approve this exact call in advance'
            }
            hint={
              !tool?.version
                ? 'This tool enforces no version, so it runs under your ordinary Policy.'
                : draft.approval && !approved
                  ? `Approved for version ${draft.approval.version}. Review the action before approving version ${tool.version}.`
                  : 'It then runs once per firing without asking. Any change to the tool, its arguments or its version asks again.'
            }
            disabled={!tool?.version}
            checked={approved}
            onChange={(on) =>
              sub.set({ approval: on && tool?.version ? { version: tool.version } : null })
            }
          />
        </div>
      </fieldset>
      <SaveBar
        label="Apply action"
        shown={sub.edited || argumentsError !== undefined}
        pending={sub.pending}
        blocked={argumentsError !== undefined}
        save={sub.apply}
        discard={sub.discard}
        error={sub.error}
      />
    </div>
  );
}
