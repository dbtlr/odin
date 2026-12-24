import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CallerView, CallersView, PairingRequest } from '../../../callers-api.ts';
import { ActionPopup } from '../../action-popup.tsx';
import { Notice } from '../../chat/composer.tsx';
import { clock } from '../../chat/status.tsx';
import { TopicIcon } from '../../chat/topic-icon.tsx';
import { sendRequestName } from '@odin/core/requests/names';
import { explanation } from '../../chat/use-threads.ts';
import { Check } from '../../check-row.tsx';
import { ToolName } from '../../schedules/tool-name.tsx';
import { Alert, Back, CallerLamp, Progress } from '../glyphs.tsx';
import { Note } from '../note.tsx';
import type { CallersState } from './use-callers.ts';
import { dayWords, grantWords, momentWords, toolGroups } from './words.ts';

// The Callers section in Settings (apps/odin/DESIGN.md, "Callers"): the list,
// a page for each waiting request, and a page for each Caller.

/** The page open in the section: a waiting request, a Caller, or the list. */
export interface CallersPlace {
  readonly pairing?: string;
  readonly caller?: string;
}

interface PageProps {
  readonly state: CallersState;
  readonly place: CallersPlace;
  readonly phone: boolean;
  readonly thread?: string;
  /** The Agent's name. */
  readonly name: string;
  /** Opens another page of the section. */
  readonly go: (place: CallersPlace) => void;
}

/** A page's heading, which takes focus when the control that led here is gone. */
function Title({ children }: { readonly children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) {
      heading.current?.focus();
    }
  }, []);
  return (
    <h1 ref={heading} tabIndex={-1}>
      {children}
    </h1>
  );
}

function BackToCallers({ thread }: { readonly thread?: string }) {
  return (
    <Link
      className="text-action back-link callers-back"
      to="/chat"
      search={{ thread, settings: 'callers' }}
    >
      <Back />
      Callers
    </Link>
  );
}

const notServed = 'Odin doesn’t serve this now.';

interface ChoicesProps {
  readonly served: ReadonlyArray<string>;
  /** The tools the Caller has now, which stay listed when Odin no longer serves them. */
  readonly granted: ReadonlyArray<string>;
  readonly ticked: ReadonlyArray<string>;
  /** Takes the new ticks. Without it the rows are read only. */
  readonly change?: (tools: ReadonlyArray<string>) => void;
  /** The Agent's name. */
  readonly agent: string;
}

/**
 * Whether a Caller may send Requests: a section of its own, because it opens
 * up more than any one tool. Absent when Odin does not serve them and the
 * Caller was not granted them.
 */
function RequestsChoice({ served, granted, ticked, change, agent }: ChoicesProps) {
  const serves = served.includes(sendRequestName);
  if (!serves && !granted.includes(sendRequestName)) {
    return null;
  }
  return (
    <section className="caller-requests" aria-labelledby="caller-requests-heading">
      <h2 id="caller-requests-heading">Requests</h2>
      <p className="hint-line">A Request asks {agent} to do some work and send back a reply.</p>
      <Check
        label="Let it send Requests"
        hint={
          serves
            ? `${agent} answers with everything it can read: every Thread, memory, the briefs and your Connections. It asks you before it changes anything, unless a Policy rule says otherwise.`
            : notServed
        }
        checked={ticked.includes(sendRequestName)}
        disabled={!change}
        onChange={(checked) =>
          change?.(
            checked
              ? [...ticked, sendRequestName]
              : ticked.filter((name) => name !== sendRequestName),
          )
        }
      />
    </section>
  );
}

/**
 * The tools a Caller may be granted, in groups, each a checkbox row as on a
 * Schedule's Access. Select all and Clear all leave Requests alone.
 */
function ToolChoices({ served, granted, ticked, change, agent }: ChoicesProps) {
  const names = [...new Set([...served, ...granted])].filter((name) => name !== sendRequestName);
  if (names.length === 0) {
    return null;
  }
  const all = names.every((name) => ticked.includes(name));
  const requests = ticked.filter((name) => name === sendRequestName);
  return (
    <div className="caller-tools" role="group" aria-labelledby="caller-tools-heading">
      <div className="caller-tools-head">
        <h2 id="caller-tools-heading">Tools it may use</h2>
        {change && (
          <Button
            className="text-action"
            onClick={() => change(all ? requests : [...requests, ...names])}
          >
            {all ? 'Clear all' : 'Select all'}
          </Button>
        )}
      </div>
      <p className="hint-line caller-tools-hint">
        What the project can read directly, without asking {agent}.
      </p>
      {toolGroups(names).map(({ title, tools }) => (
        <section key={title} aria-label={title}>
          <h3>{title}</h3>
          {tools.map(({ name, label, hint }) => {
            const said = served.includes(name) ? hint : notServed;
            return (
              <Check
                key={name}
                label={<ToolName name={name} title={label} />}
                hint={said}
                checked={ticked.includes(name)}
                disabled={!change}
                onChange={(checked) =>
                  change?.(checked ? [...ticked, name] : ticked.filter((ticks) => ticks !== name))
                }
              />
            );
          })}
        </section>
      ))}
    </div>
  );
}

/** What to tick before Approve or Save can be pressed. `doing` is what the button does. */
function NothingTicked({
  served,
  doing,
}: {
  readonly served: ReadonlyArray<string>;
  readonly doing: 'approve' | 'save';
}) {
  return (
    <span className="blocked">
      {served.includes(sendRequestName)
        ? `To ${doing}, let it send Requests or choose a tool.`
        : `Choose at least one tool to ${doing}.`}
    </span>
  );
}

function Pending({ children }: { readonly children: ReactNode }) {
  return (
    <div className="save-bar">
      <Button className="solid checking" disabled>
        <Progress />
        {children}
      </Button>
    </div>
  );
}

function ApprovalPage({
  request,
  view,
  state,
  thread,
  name: agent,
  go,
}: Pick<PageProps, 'state' | 'thread' | 'name' | 'go'> & {
  readonly request: PairingRequest;
  readonly view: CallersView;
}) {
  const form = state.approvalForm(request);
  const { name, tools, replaces, problem } = form;
  const save = state.saves.get(request.id);
  const pending = save?.kind === 'pending';
  async function approve() {
    const paired = await state.approve(request);
    if (paired !== undefined) {
      go({ caller: paired });
    }
  }
  async function decline() {
    if (await state.decline(request)) {
      go({});
    }
  }
  return (
    <>
      <BackToCallers thread={thread} />
      <Title>Pair a Caller</Title>
      <p className="pairing-lead">Check that your session shows this code.</p>
      <p className="pairing-code">{request.code}</p>
      <p className="section-line caller-times">
        Asked at {clock(request.requestedAt)}. Expires at {clock(request.expiresAt)}.
      </p>
      {replaces && (
        <p className="note pairing-again" data-kind="alert">
          <Alert />
          <span>
            <strong>
              <bdi>{replaces.name}</bdi> is already {replaces.status}.
            </strong>{' '}
            {replaces.status === 'paired'
              ? 'Approving replaces its key, so the key it uses now stops working.'
              : 'Approving gives it a new key.'}{' '}
            What it may do now is ticked.
          </span>
        </p>
      )}
      <fieldset className="fields caller-fields" disabled={pending}>
        <Field className="setting" invalid={problem ? true : undefined}>
          <FieldLabel>Name</FieldLabel>
          <Input
            value={name}
            onValueChange={(next) => state.editApproval(request, { name: next })}
          />
          <FieldDescription>
            Policy rules use this name. It can’t change after you approve.
          </FieldDescription>
          {problem && <Note kind="alert">{problem}</Note>}
        </Field>
        {[RequestsChoice, ToolChoices].map((Choice) => (
          <Choice
            key={Choice.name}
            served={view.tools}
            granted={replaces?.tools ?? []}
            ticked={tools}
            agent={agent}
            change={(next) => state.editApproval(request, { tools: next })}
          />
        ))}
      </fieldset>
      {save?.kind === 'refused' && <Note kind="alert">{save.error}</Note>}
      {pending ? (
        <Pending>Saving…</Pending>
      ) : (
        <div className="save-bar">
          <Button
            className="solid save"
            disabled={problem !== undefined || tools.length === 0}
            data-agent-confirm="Approve this pairing"
            onClick={() => void approve()}
          >
            {replaces?.status === 'paired' ? 'Approve and replace key' : 'Approve'}
          </Button>
          <Button className="outline-action" onClick={() => void decline()}>
            Decline
          </Button>
          {tools.length === 0 && <NothingTicked served={view.tools} doing="approve" />}
        </div>
      )}
    </>
  );
}

function RevokeKey({
  caller,
  state,
  phone,
}: {
  readonly caller: CallerView;
  readonly state: CallersState;
  readonly phone: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function revoke() {
    setPending(true);
    setError(undefined);
    try {
      await state.revoke(caller.name);
    } catch (error_) {
      setError(explanation(error_));
    } finally {
      setPending(false);
    }
  }
  return (
    <ActionPopup
      phone={phone}
      align="start"
      title={`Revoke ${caller.name}’s key?`}
      open={open}
      onOpenChange={(next) => {
        if (!pending) {
          setError(undefined);
          setOpen(next);
        }
      }}
      trigger={{ className: 'outline-action revoke-key', children: 'Revoke key' }}
    >
      <div className="topic-body">
        <p>
          Its next call is refused. Its name, tools and Policy rules stay, and you can pair it
          again.
        </p>
        <Button
          className="solid"
          disabled={pending}
          data-agent-confirm="Revoke this key"
          onClick={() => void revoke()}
        >
          Revoke key
        </Button>
        <Button className="topic-dismiss" disabled={pending} onClick={() => setOpen(false)}>
          Keep key
        </Button>
        {error && <Notice text={error} />}
      </div>
    </ActionPopup>
  );
}

function CallerPage({
  caller,
  view,
  state,
  phone,
  thread,
  name: agent,
}: Pick<PageProps, 'state' | 'phone' | 'thread' | 'name'> & {
  readonly caller: CallerView;
  readonly view: CallersView;
}) {
  const { name, lastCalledAt, revokedAt } = caller;
  const revoked = caller.status === 'revoked';
  const draft = revoked ? undefined : state.edits.get(name);
  const save = state.saves.get(name);
  const pending = save?.kind === 'pending';
  const stale = draft !== undefined && draft.revision !== caller.revision;
  const tools = draft?.tools ?? caller.tools;
  const since =
    revokedAt === null
      ? `Paired ${momentWords(caller.pairedAt)}.`
      : `Revoked ${momentWords(revokedAt)}.`;
  const called =
    lastCalledAt !== null
      ? `Last called ${momentWords(lastCalledAt)}.`
      : revoked
        ? 'Never called.'
        : 'Not called yet.';
  return (
    <>
      <BackToCallers thread={thread} />
      {/* A revoked key takes its button with it, so the heading takes focus again. */}
      <Title key={caller.status}>
        <bdi>{name}</bdi>
      </Title>
      <p className="section-line caller-times">
        {since} {called}
      </p>
      {save?.kind === 'paired' && (
        <Note kind="done">
          Paired at {clock(save.at)}. Its session has 10 minutes to collect the key.
        </Note>
      )}
      <fieldset className="fields caller-fields" disabled={pending}>
        {[RequestsChoice, ToolChoices].map((Choice) => (
          <Choice
            key={Choice.name}
            served={view.tools}
            granted={caller.tools}
            ticked={tools}
            agent={agent}
            {...(!revoked && {
              change: (next: ReadonlyArray<string>) => state.editTools(caller, next),
            })}
          />
        ))}
      </fieldset>
      {stale ? (
        <Note kind="alert">
          This Caller changed after you edited it. Choose Discard to load its tools, then make your
          change again.
        </Note>
      ) : (
        save?.kind === 'refused' && <Note kind="alert">{save.error}</Note>
      )}
      {save?.kind === 'saved' && !draft && (
        <Note kind="done">Saved at {clock(save.at)}. Its next call follows these tools.</Note>
      )}
      {pending ? (
        <Pending>Saving…</Pending>
      ) : (
        draft && (
          <div className="save-bar">
            <Button
              className="solid save"
              disabled={stale || tools.length === 0}
              data-agent-confirm="Save this Caller’s tools"
              onClick={() => void state.saveTools(name)}
            >
              Save
            </Button>
            <Button className="text-action" onClick={() => state.discardTools(name)}>
              Discard
            </Button>
            {tools.length === 0 && !stale && <NothingTicked served={view.tools} doing="save" />}
          </div>
        )
      )}
      <section className="caller-key" aria-labelledby="caller-key-heading">
        <h2 id="caller-key-heading">Key</h2>
        {revoked ? (
          <p className="hint-line">
            It has no key. To use it again, pair the project under the same name.
          </p>
        ) : (
          <>
            <p className="hint-line">
              Odin can’t show the key again. If it’s lost, pair again under the same name.
            </p>
            <RevokeKey caller={caller} state={state} phone={phone} />
          </>
        )}
      </section>
    </>
  );
}

/** One group of Callers on the list, or nothing when it is empty. */
function CallerRows({
  title,
  callers,
  thread,
}: {
  readonly title: string;
  readonly callers: ReadonlyArray<CallerView>;
  readonly thread?: string;
}) {
  if (callers.length === 0) {
    return null;
  }
  return (
    <section className="caller-group" aria-label={title}>
      <h2>{title}</h2>
      {callers.map(({ name, tools, pairedAt, revokedAt }) => (
        <Link
          key={name}
          className="caller-row"
          to="/chat"
          search={{ thread, settings: 'callers', caller: name }}
        >
          <span>
            <bdi className="caller-name">{name}</bdi>
            <small>
              {revokedAt === null
                ? `${grantWords(tools)}, paired ${dayWords(pairedAt)}`
                : `Revoked ${dayWords(revokedAt)}`}
            </small>
          </span>
          <TopicIcon name="chevron" />
        </Link>
      ))}
    </section>
  );
}

function CallerList({
  view,
  thread,
  go,
}: Pick<PageProps, 'thread' | 'go'> & { readonly view: CallersView }) {
  const { waiting, callers, tools } = view;
  return (
    <>
      {waiting.map((request) => (
        <section
          key={request.id}
          className="slip pairing-slip"
          aria-labelledby={`pairing-${request.id}`}
        >
          <h2 id={`pairing-${request.id}`} className="slip-heading">
            <CallerLamp />
            Wants to pair
          </h2>
          <p className="slip-request">{request.name}</p>
          <p className="slip-detail">
            <span className="kept">
              Code <code>{request.code}</code>,
            </span>{' '}
            <span className="kept">expires at {clock(request.expiresAt)}</span>
          </p>
          <div className="slip-controls">
            <Button
              className="outline-action"
              aria-label={`Review ${request.name}`}
              onClick={() => go({ pairing: request.id })}
            >
              Review
            </Button>
          </div>
        </section>
      ))}
      <CallerRows
        title="Paired"
        callers={callers.filter(({ status }) => status === 'paired')}
        thread={thread}
      />
      <CallerRows
        title="Revoked"
        callers={callers.filter(({ status }) => status === 'revoked')}
        thread={thread}
      />
      <p className="hint-line callers-how">
        {tools.length === 0
          ? 'Odin serves no tools to Callers. To pair a project, list tools in the mcp section of Odin’s configuration and restart it.'
          : 'To pair a project, start from a session in it. Its request shows here with a code.'}
      </p>
    </>
  );
}

/** Why the Callers could not be read, with a way to try again, or nothing while they load. */
function LoadError({ state: { loadError, refresh } }: Pick<PageProps, 'state'>) {
  return (
    loadError && (
      <div className="load-error">
        <Note kind="alert">{loadError}</Note>
        <Button className="outline-action" onClick={refresh}>
          Try again
        </Button>
      </div>
    )
  );
}

/** The Callers section, at the page `place` names. */
export function CallersPage({ state, place, phone, thread, name, go }: PageProps) {
  const { view } = state;
  const request = view?.waiting.find(({ id }) => id === place.pairing);
  const caller = view?.callers.find(({ name }) => name === place.caller);
  const named = place.pairing !== undefined || place.caller !== undefined;
  return (
    <div className="reading">
      <div className="column settings-page callers-page">
        {view && request ? (
          <ApprovalPage key={request.id} {...{ request, view, state, thread, name, go }} />
        ) : view && caller ? (
          <CallerPage key={caller.name} {...{ caller, view, state, phone, thread, name }} />
        ) : named ? (
          <>
            <BackToCallers thread={thread} />
            <Title>{place.pairing === undefined ? 'Caller' : 'Pair a Caller'}</Title>
            {view ? (
              <Note kind="alert">
                {place.pairing === undefined
                  ? 'No Caller has this name.'
                  : 'This request no longer waits: it expired or was already answered. Start pairing again from the session.'}
              </Note>
            ) : (
              <LoadError state={state} />
            )}
          </>
        ) : (
          <>
            {phone && (
              <Link
                className="text-action back-link"
                to="/chat"
                search={{ thread, settings: 'index' }}
              >
                <Back />
                Settings
              </Link>
            )}
            <Title>Callers</Title>
            <p className="section-line">
              Projects outside Odin that may read what Odin keeps or ask it for work. Each has its
              own key.
            </p>
            {!view && <LoadError state={state} />}
            {view && <CallerList view={view} thread={thread} go={go} />}
          </>
        )}
      </div>
    </div>
  );
}
