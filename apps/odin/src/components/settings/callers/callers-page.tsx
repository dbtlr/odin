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
import { explanation } from '../../chat/use-threads.ts';
import { Check } from '../../check-row.tsx';
import { ToolName } from '../../schedules/tool-name.tsx';
import { Alert, Back, CallerLamp, Progress } from '../glyphs.tsx';
import { Note } from '../note.tsx';
import type { CallersState } from './use-callers.ts';
import { dayWords, momentWords, toolCount, toolGroups } from './words.ts';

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

/** The tools a Caller may be granted, in groups, each a checkbox row as on a Schedule's Access. */
function ToolChoices({
  served,
  granted,
  ticked,
  change,
}: {
  readonly served: ReadonlyArray<string>;
  /** The tools the Caller has now, which stay listed when Odin no longer serves them. */
  readonly granted: ReadonlyArray<string>;
  readonly ticked: ReadonlyArray<string>;
  /** Takes the new ticks. Without it the rows are read only. */
  readonly change?: (tools: ReadonlyArray<string>) => void;
}) {
  const names = [...new Set([...served, ...granted])];
  const all = names.every((name) => ticked.includes(name));
  return (
    <div className="caller-tools" role="group" aria-labelledby="caller-tools-heading">
      <div className="caller-tools-head">
        <h2 id="caller-tools-heading">Tools it may use</h2>
        {change && names.length > 0 && (
          <Button className="text-action" onClick={() => change(all ? [] : names)}>
            {all ? 'Clear all' : 'Select all'}
          </Button>
        )}
      </div>
      {toolGroups(names).map(({ title, tools }) => (
        <section key={title} aria-label={title}>
          <h3>{title}</h3>
          {tools.map(({ name, label, hint }) => {
            const said = served.includes(name) ? hint : 'Odin doesn’t serve this now.';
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
  go,
}: Pick<PageProps, 'state' | 'thread' | 'go'> & {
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
            The tools it has are ticked.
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
        <ToolChoices
          served={view.tools}
          granted={replaces?.tools ?? []}
          ticked={tools}
          change={(next) => state.editApproval(request, { tools: next })}
        />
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
          {tools.length === 0 && (
            <span className="blocked">Choose at least one tool to approve.</span>
          )}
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
}: Pick<PageProps, 'state' | 'phone' | 'thread'> & {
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
        <ToolChoices
          served={view.tools}
          granted={caller.tools}
          ticked={tools}
          {...(!revoked && {
            change: (next: ReadonlyArray<string>) => state.editTools(caller, next),
          })}
        />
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
            {tools.length === 0 && !stale && (
              <span className="blocked">Choose at least one tool to save.</span>
            )}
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
                ? `${toolCount(tools.length)}, paired ${dayWords(pairedAt)}`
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
export function CallersPage({ state, place, phone, thread, go }: PageProps) {
  const { view } = state;
  const request = view?.waiting.find(({ id }) => id === place.pairing);
  const caller = view?.callers.find(({ name }) => name === place.caller);
  const named = place.pairing !== undefined || place.caller !== undefined;
  return (
    <div className="reading">
      <div className="column settings-page callers-page">
        {view && request ? (
          <ApprovalPage key={request.id} {...{ request, view, state, thread, go }} />
        ) : view && caller ? (
          <CallerPage key={caller.name} {...{ caller, view, state, phone, thread }} />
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
              Projects outside Odin that may read what Odin keeps. Each has its own key.
            </p>
            {!view && <LoadError state={state} />}
            {view && <CallerList view={view} thread={thread} go={go} />}
          </>
        )}
      </div>
    </div>
  );
}
