import type {
  ApprovalAnswer,
  ApprovalReason,
  Exchange,
  ExchangeApproval,
  ThreadSummary,
} from '@odin/core';
import { Link } from '@tanstack/react-router';
import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import {
  Drawer,
  DrawerBackdrop,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@ui-sdk/react/drawer';
import {
  Popover,
  PopoverArrow,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { StateGlyph } from '../settings/glyphs.tsx';
import { CompleteArguments } from './arguments.tsx';
import { Notice } from './composer.tsx';
import { explanation } from './use-threads.ts';
import { Chevron } from './chevron.tsx';
import { clock } from './status.tsx';
import { ProposalFacts } from './proposal.tsx';
import { PinnedSlip } from './slip-scroll.tsx';

/** Sends the owner's answer to one Approval; rejects with the server's sentence. */
export type AnswerApproval = (approvalId: string, answer: ApprovalAnswer) => Promise<void>;

/** The Approval kind's glyph, outlined, as a fold shows it. */
export function ApprovalGlyph() {
  return (
    <svg
      className="kind"
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path d="M10 2.6 17.4 10 10 17.4 2.6 10Z" />
    </svg>
  );
}

/** The slip's detail line: why the call waits for the owner. `name` is the Agent's. */
export function whyItAsked(why: ApprovalReason, name: string) {
  switch (why.source) {
    case 'judge':
      return why.reason;
    case 'owner-choice':
      return why.choice === 'title'
        ? `You titled it yourself, so ${name} asks before renaming it.`
        : why.choice === 'topic'
          ? `You filed it yourself, so ${name} asks before moving it.`
          : `Only you can give a Schedule these permissions, so ${name} asks before it starts.`;
    case 'policy':
      return why.raisedForUnreadableRule
        ? 'A Policy rule the server can’t read asks you before this tool runs.'
        : 'Your Policy asks you before this tool runs.';
  }
}

/** A request split into its question and the detail after it. */
export interface SplitRequest {
  readonly request: string;
  readonly detail?: string;
}

/**
 * What the slip asks. A request that leaves something out gives way to its
 * question, over the complete arguments. A Schedule tool's request splits into
 * its question and the sentence after it that says what will happen, which the
 * slip shows as its detail; a question mark inside an isolated argument, such
 * as a name, never splits.
 */
export function question(
  approval: Pick<ExchangeApproval, 'request' | 'question' | 'why'>,
): SplitRequest {
  if (approval.question !== undefined) {
    return { request: approval.question };
  }
  if (approval.why.source !== 'owner-choice' || approval.why.choice !== 'schedule') {
    return { request: approval.request };
  }
  let depth = 0;
  for (let at = 0; at < approval.request.length; at += 1) {
    const char = approval.request[at];
    depth += char === '\u2068' ? 1 : char === '\u2069' ? -1 : 0;
    if (depth === 0 && char === '?' && approval.request[at + 1] === ' ') {
      return {
        request: approval.request.slice(0, at + 1),
        detail: approval.request.slice(at + 2),
      };
    }
  }
  return { request: approval.request };
}
/** How the Run of an unanswered Approval ended, when the owner did not stop it. */
export type EndedUnanswered = 'failed' | 'cut-off';

/**
 * The fold's sentence: the outcome, and when the owner answered. An Approval
 * nobody answered says what ended its Run: the owner's Stop, unless `ended`
 * says the Run failed or was cut off.
 */
function foldSentence(approval: ExchangeApproval, ended?: EndedUnanswered): ReactNode {
  if (approval.state === 'retired' || approval.state === 'waiting') {
    return ended === 'failed'
      ? 'Not answered before the reply failed'
      : ended === 'cut-off'
        ? 'Not answered before the reply was cut off'
        : 'You stopped before answering';
  }
  const verb = approval.state === 'approved' ? 'approved' : 'declined';
  return (
    <>
      You {verb} <code>{approval.toolName}</code>{' '}
      <span className="fold-when">at {clock(approval.answeredAt ?? approval.requestedAt)}</span>
    </>
  );
}

interface SlipProps {
  readonly approval: ExchangeApproval;
  /** The Agent's name, for the detail line. */
  readonly name: string;
  /** Who was behind the Run, which the detail names when it was a Caller. */
  readonly asked?: AskedFor;
  readonly onAnswer: (answer: ApprovalAnswer) => Promise<void>;
  /**
   * Wraps the heading line, so a popover or a sheet can make it its title.
   * There the slip scrolls over its pinned buttons.
   */
  readonly heading?: (line: ReactNode) => ReactNode;
}

/** In a popover or sheet too short to pin the buttons, a refusal would appear out of view. */
const scrollToNotice = (notice: HTMLElement | null) => {
  notice?.scrollIntoView({ block: 'nearest' });
};

/**
 * An Approval slip: the request the tool wrote, why it asked, and a button
 * named for each action. Every piece of its text came from a tool or a model,
 * so all of it is set as plain text.
 */
export function ApprovalSlip({ approval, name, asked: by, onAnswer, heading }: SlipProps) {
  const id = useId();
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  async function answer(given: ApprovalAnswer) {
    setPending(true);
    setRefusal(undefined);
    try {
      await onAnswer(given);
    } catch (error) {
      setRefusal(explanation(error));
    } finally {
      setPending(false);
    }
  }
  const line = (
    <>
      <StateGlyph list="waiting.approval" />
      Needs your approval
    </>
  );
  const asked = (
    <>
      <div className="slip-heading" id={`${id}-heading`}>
        {heading ? heading(line) : line}
      </div>
      <p className="slip-request" id={`${id}-request`}>
        {question(approval).request}
      </p>
      <p className="slip-detail" id={`${id}-detail`}>
        <Detail approval={approval} name={name} asked={by} />
      </p>
      {approval.proposal && <ProposalFacts proposal={approval.proposal} name={name} />}
      {approval.arguments !== undefined && <CompleteArguments argumentsText={approval.arguments} />}
    </>
  );
  const controls = (
    <>
      <div className="slip-controls">
        <Button
          className="solid"
          disabled={pending}
          data-agent-confirm={approval.request}
          onClick={() => void answer('approved')}
        >
          {approval.approve}
        </Button>
        <Button
          className="outline-action"
          disabled={pending}
          onClick={() => void answer('declined')}
        >
          {approval.deny}
        </Button>
      </div>
      {refusal && (
        <div ref={heading && scrollToNotice}>
          <Notice text={refusal} />
        </div>
      )}
    </>
  );
  return (
    <section
      className="slip"
      aria-labelledby={`${id}-heading ${id}-request`}
      aria-describedby={`${id}-detail`}
    >
      {heading ? (
        <PinnedSlip foot={controls}>{asked}</PinnedSlip>
      ) : (
        <>
          {asked}
          {controls}
        </>
      )}
    </section>
  );
}

/** Who was behind the Run that asked: the owner in chat, one Schedule's execution, or a Caller. */
export type AskedFor = 'owner' | { readonly schedule: string } | { readonly caller: string };

/**
 * The detail under what an Approval asks: for a Caller's Request who asked,
 * first, then why the call waits.
 */
function Detail({
  approval,
  name,
  asked,
}: {
  readonly approval: ExchangeApproval;
  readonly name: string;
  readonly asked?: AskedFor;
}) {
  return (
    <>
      {typeof asked === 'object' && 'caller' in asked && (
        <>
          <bdi>{asked.caller}</bdi> asked for this.{' '}
        </>
      )}
      {question(approval).detail ?? whyItAsked(approval.why, name)}
    </>
  );
}

const Forward = () => (
  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" className="forward">
    <path
      d="m6 3 5 5-5 5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** Who was behind a Thread's exchange: the Caller of a Request, or the owner. */
export const askedFor = (entry: Pick<Exchange, 'caller'> | undefined): AskedFor =>
  entry?.caller === undefined ? 'owner' : { caller: entry.caller };

/**
 * Opens the Policy page with a new rule for the tool this Approval asked
 * about and the Run's Principal, its outcome left for the owner to pick.
 * Only the Policy and the Judge ask in ways a rule can change.
 */
function MakeRuleLink({
  approval,
  asked,
}: {
  readonly approval: ExchangeApproval;
  readonly asked: AskedFor;
}) {
  if (approval.why.source === 'owner-choice') {
    return null;
  }
  return (
    <Link
      className="make-rule-link"
      to="/chat"
      search={(previous) => ({
        thread: previous.thread,
        settings: 'policy',
        draftTool: approval.toolName,
        draftSchedule: asked !== 'owner' && 'schedule' in asked ? asked.schedule : undefined,
        draftCaller: asked !== 'owner' && 'caller' in asked ? asked.caller : undefined,
      })}
    >
      Make a rule for this tool
      <Forward />
    </Link>
  );
}

/** A slip once answered or retired: one line that opens to what was asked. */
export function ApprovalFold({
  approval,
  name,
  trigger,
  ended,
  asked,
}: {
  readonly approval: ExchangeApproval;
  readonly name: string;
  readonly trigger?: Ref<HTMLButtonElement>;
  readonly ended?: EndedUnanswered;
  /** The Run's Principal, which a new rule from the fold's link is for; without it the fold has no link. */
  readonly asked?: AskedFor;
}) {
  return (
    <Collapsible className="approval-fold">
      <CollapsibleTrigger ref={trigger} className="fold">
        <ApprovalGlyph />
        <span className="fold-sentence">{foldSentence(approval, ended)}</span>
        <Chevron />
      </CollapsibleTrigger>
      <CollapsiblePanel className="details">
        <p className="slip-request">{question(approval).request}</p>
        <p className="fold-detail">
          <Detail approval={approval} name={name} asked={asked} />
        </p>
        {approval.arguments !== undefined && (
          <CompleteArguments argumentsText={approval.arguments} />
        )}
        {asked && <MakeRuleLink approval={approval} asked={asked} />}
      </CollapsiblePanel>
    </Collapsible>
  );
}

/**
 * One Approval where its Run waited: the slip while it waits, else its fold.
 * When the owner answers here, focus moves to the fold that replaces the slip.
 */
export function ApprovalEntry({
  approval,
  name,
  answer,
  ended,
  asked,
}: {
  readonly approval: ExchangeApproval;
  readonly name: string;
  readonly answer?: AnswerApproval;
  /** Set for a Run that failed or was cut off, so an unanswered fold says so. */
  readonly ended?: EndedUnanswered;
  readonly asked?: AskedFor;
}) {
  const answered = useRef(false);
  const fold = useRef<HTMLButtonElement>(null);
  const open = approval.state === 'waiting';
  useLayoutEffect(() => {
    if (!open && answered.current) {
      answered.current = false;
      fold.current?.focus();
    }
  }, [open]);
  if (!open) {
    return (
      <ApprovalFold approval={approval} name={name} trigger={fold} ended={ended} asked={asked} />
    );
  }
  return (
    <ApprovalSlip
      approval={approval}
      name={name}
      asked={asked}
      onAnswer={async (given) => {
        await answer?.(approval.id, given);
        answered.current = true;
      }}
    />
  );
}

/**
 * A Needs you row's Answer action: it opens the row's oldest unanswered slip
 * without leaving the open Thread, in a popover at desktop width and a bottom
 * sheet on a phone. It closes once the slip is answered, here or elsewhere.
 */
export function AnswerAction({
  row,
  name,
  phone,
  answer,
}: {
  readonly row: ThreadSummary;
  /** The Agent's name, for the slip's detail line. */
  readonly name: string;
  readonly phone: boolean;
  readonly answer: (
    row: ThreadSummary,
    approvalId: string,
    answer: ApprovalAnswer,
  ) => Promise<void>;
}) {
  const oldest = row.latest?.approvals?.find(({ state }) => state === 'waiting');
  const [shown, setShown] = useState<string>();
  const showing = row.latest?.approvals?.find(({ id }) => id === shown);
  const open = showing?.state === 'waiting';
  const shared = {
    open,
    onOpenChange: (next: boolean) => setShown(next ? oldest?.id : undefined),
  };
  const trigger = {
    className: 'row-action',
    'aria-label': 'Answer in ' + row.title,
    disabled: oldest === undefined,
    children: <span>Answer</span>,
  };
  const slip = (title: (line: ReactNode) => ReactNode) =>
    showing && (
      <ApprovalSlip
        approval={showing}
        name={name}
        asked={askedFor(row.latest)}
        heading={title}
        onAnswer={async (given) => {
          await answer(row, showing.id, given);
          setShown(undefined);
        }}
      />
    );
  if (phone) {
    return (
      <Drawer {...shared} side="bottom">
        <DrawerTrigger {...trigger} />
        <DrawerBackdrop className="topic-scrim" />
        <DrawerContent className="slip-popup slip-sheet" initialFocus="content">
          <div
            className="topic-grabber"
            // Keeps the drag its own. Over scrolled arguments it would scroll them.
            onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
          />
          {slip((line) => (
            <DrawerTitle className="slip-title">{line}</DrawerTitle>
          ))}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover {...shared} modal>
      <PopoverTrigger {...trigger} />
      <PopoverContent
        className="slip-popup slip-popover"
        side="right"
        align="center"
        // Past the row's end padding, so the popover sits over the Thread page's left edge.
        sideOffset={34}
        initialFocus="content"
      >
        <PopoverArrow className="slip-pointer" />
        {slip((line) => (
          <PopoverTitle className="slip-title">{line}</PopoverTitle>
        ))}
      </PopoverContent>
    </Popover>
  );
}
