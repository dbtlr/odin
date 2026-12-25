import {
  DestinationPicker,
  ThreadMenu,
  ThreadFiling,
  TopicBack,
  TopicFilter,
} from '../components/chat/topics.tsx';

import { ThemeChooser } from '../theme/chooser.tsx';
import { useTheme } from '../theme/use-theme.ts';
import type { ApprovalAnswer, ThreadSummary } from '@odin/core';
import { OwnerMessage } from '../components/chat/attachments.tsx';
import { draftContent, storedContent } from '../components/chat/draft-attachments.ts';
import type { DraftAttachment } from '../components/chat/draft-attachments.ts';
import { Button } from '@ui-sdk/react/button';
import { Composer, Notice } from '../components/chat/composer.tsx';
import { ThreadList } from '../components/chat/list.tsx';
import { activeState, needsOwner, rowEntry, Status } from '../components/chat/status.tsx';
import { askedFor } from '../components/chat/approval.tsx';
import { ReportEntry } from '../components/chat/report.tsx';
import { RequestFold } from '../components/chat/request.tsx';
import { TopicIcon } from '../components/chat/topic-icon.tsx';
import { Reply } from '../components/chat/transcript.tsx';
import {
  answerApproval,
  chatId,
  startMessage,
  runRequestAgain,
  stopReply,
  editFiling,
  useThreads,
  useLiveReply,
  explanation,
} from '../components/chat/use-threads.ts';
import '../components/chat/chat.css';
import '../components/settings/settings.css';
// In the first stylesheet, so a link straight to an on-demand Settings page arrives styled.
import '../components/settings/policy/policy.css';
import '../components/settings/callers/callers.css';
import { pageIdentityOf, sections } from '../components/settings/api.ts';
import { Back, Gear } from '../components/settings/glyphs.tsx';
import { emptyPhrases, phraseFor } from '../status-phrases.ts';
import {
  CallersPage,
  PolicyPage,
  ScheduleRegion,
  SectionPage,
  usePreloadPages,
} from '../components/pages-on-demand.tsx';
import { SettingsIndex } from '../components/settings/settings-index.tsx';
import type { CallersPlace } from '../components/settings/callers/callers-page.tsx';
import { useCallers } from '../components/settings/callers/use-callers.ts';
import { usePolicy } from '../components/settings/policy/use-policy.ts';
import { ScheduleFrom, SchedulePage, placeSearch } from '../components/schedules/place.ts';
import type { SchedulePlace } from '../components/schedules/place.ts';
import { ScheduleList } from '../components/schedules/schedule-list.tsx';
import { useScheduleDrafts } from '../components/schedules/use-schedule-drafts.ts';
import { useSchedules } from '../components/schedules/use-schedules.ts';
import { useAgentSettings } from '../components/settings/use-agent-settings.ts';
import { Link, createFileRoute } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { Effect, Option, Schema } from 'effect';
import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AgentAvatar } from '../components/agent-avatar.tsx';
import { LoginCover } from '../components/login/login-cover.tsx';
import { pageIdentity } from '../server/agent-identity.ts';
import { hasLogin } from '../server/login.ts';
import type { PageIdentity } from '../server/agent-identity.ts';

// Theme is a browser preference and has its own editor outside the Agent sections.
const ChatSearch = Schema.Struct({
  thread: Schema.optional(Schema.NonEmptyString),
  settings: Schema.optional(Schema.Literals(['index', 'theme', ...sections, 'policy', 'callers'])),
  // The page open in Callers: a waiting pairing request by its id, or a Caller by its name.
  pairing: Schema.optional(Schema.NonEmptyString),
  caller: Schema.optional(Schema.NonEmptyString),
  // A new Policy rule a fold's link asks for: its tool, and the Schedule or the
  // Caller whose Run asked (the owner's otherwise).
  draftTool: Schema.optional(Schema.NonEmptyString),
  draftSchedule: Schema.optional(Schema.NonEmptyString),
  draftCaller: Schema.optional(Schema.NonEmptyString),
  settled: Schema.optional(Schema.Literal(true)),
  // Schedules (DESIGN.md, "Schedules"): the list, and the page open beside it.
  schedules: Schema.optional(Schema.Literal(true)),
  schedule: Schema.optional(Schema.NonEmptyString),
  page: Schema.optional(SchedulePage),
  run: Schema.optional(Schema.NonEmptyString),
  from: Schema.optional(ScheduleFrom),
});
const decodeChatSearch = Schema.decodeUnknownOption(ChatSearch);

// The Agent's name and avatar (docs/configuration.md, "The Agent's identity"),
// for the first paint, which the saved settings replace once they load, and
// whether the owner can log out.
const getPage = createServerFn().handler(async () => ({
  identity: await Effect.runPromise(pageIdentity),
  login: hasLogin,
}));

export const Route = createFileRoute('/chat')({
  // No selection shows home. Sending the first message gives a draft its Thread id.
  validateSearch: (search: unknown): typeof ChatSearch.Type =>
    Option.getOrElse(decodeChatSearch(search), () => ({})),
  loader: () => getPage(),
  component: Chat,
});

const samples = ['Help me plan my week', 'Draft a project update', 'Talk through a decision'];

function Welcome({
  identity,
  choose,
}: {
  readonly identity: PageIdentity;
  readonly choose: (value: string) => void;
}) {
  return (
    <div className="welcome">
      <AgentAvatar identity={identity} size={36} />
      <h1>Start your first Thread</h1>
      <p>
        Write a message below, or <span className="desktop">choose</span>
        <span className="phone">tap</span> a sample to draft it.
      </p>
      <div className="samples">
        {samples.map((text) => (
          <Button key={text} className="outline-action" onClick={() => choose(text)}>
            {text}
          </Button>
        ))}
      </div>
    </div>
  );
}
function Chat() {
  const {
    thread: selected,
    settings: settingsView,
    settled: settledSearch,
    schedules: schedulesSearch,
    draftTool,
    draftCaller,
    draftSchedule,
    pairing: pairingSearch,
    caller: callerSearch,
    ...placeSearchParams
  } = Route.useSearch();
  const navigate = Route.useNavigate();
  const appearance = useTheme(settingsView === 'theme');
  const destination = useRef<HTMLElement>(null);
  const choosing = useRef(false);
  useLayoutEffect(() => {
    if (choosing.current && appearance.saved) {
      destination.current?.focus({ preventScroll: true });
    }
    choosing.current = appearance.saved === null;
  }, [appearance.saved]);
  const agentSettings = useAgentSettings();
  const { settings, reload: reloadSettings } = agentSettings;
  const policy = usePolicy();
  const { reload: reloadPolicy } = policy;
  const { identity: loadedIdentity, login } = Route.useLoaderData();
  const identity = settings ? pageIdentityOf(settings) : loadedIdentity;
  const inSettings = settingsView !== undefined;
  // The Policy page lists each Caller by name, so a new one reads it again.
  const callers = useCallers({ enabled: inSettings, onPaired: reloadPolicy });
  const settledView = !!settledSearch && !inSettings;
  const inSchedules = !!schedulesSearch && !inSettings && !settledView;
  const scheduleDrafts = useScheduleDrafts();
  usePreloadPages();
  useEffect(() => {
    if (inSettings) {
      reloadSettings();
      reloadPolicy();
    }
  }, [inSettings, reloadSettings, reloadPolicy]);
  const { view, rows, topics, error, loginEnded, refresh, schedulesWaiting, pairing } =
    useThreads(selected);
  const latest = view?.transcript.at(-1);
  const active = activeState(latest);
  // The live output an answer named, followed until the view shows the Run
  // going again or the output ends with the waiting notice. A Run that waits
  // again shows its text from the stored replies, where it waited.
  const [following, setFollowing] = useState<{ run: string; liveOutput: string }>();
  const followAnswer =
    following && latest?.status === 'waiting' && latest.runId === following.run
      ? following.liveOutput
      : undefined;
  const live = useLiveReply(active ? latest?.liveOutput : followAnswer, refresh);
  useEffect(() => {
    if (live.waiting) {
      setFollowing(undefined);
    }
  }, [live.waiting]);
  const open = rows?.find((row) => row.threadId === selected);
  const listed = rows?.filter((row) => !row.settledAt);
  const settledRows = rows?.filter((row) => row.settledAt) ?? [];
  const home = selected === undefined;
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width:1023px)');
    const changed = () => setPhone(media.matches);
    changed();
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  // At desktop width the first Schedule's page opens beside the list; on a
  // phone the list is a screen of its own until a page is chosen.
  const scheduleState = useSchedules({
    enabled: inSchedules,
    scheduleId: placeSearchParams.schedule,
    executionId: placeSearchParams.run,
  });
  const firstSchedule =
    scheduleState.data?.schedules
      .filter((schedule) => schedule.waiting > 0 || schedule.status === 'active')
      .toSorted(
        (a, b) => b.waiting - a.waiting || (a.nextFiring ?? '9').localeCompare(b.nextFiring ?? '9'),
      )[0] ?? scheduleState.data?.schedules[0];
  const place: SchedulePlace = placeSearchParams;
  const openFirst =
    inSchedules && !phone && place.schedule === undefined && place.page === undefined;
  const firstId = firstSchedule?.id;
  useEffect(() => {
    if (openFirst && firstId !== undefined) {
      void navigate({ search: placeSearch(selected, { schedule: firstId }), replace: true });
    }
  }, [openFirst, firstId, navigate, selected]);
  const schedulePageOpen =
    inSchedules && (!phone || place.schedule !== undefined || place.page !== undefined);
  const goSchedule = (next: SchedulePlace) =>
    void navigate({ search: placeSearch(selected, next) });
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const [attached, setAttached] = useState(new Map<string, ReadonlyArray<DraftAttachment>>());
  const [errors, setErrors] = useState(new Map<string, string>());
  const [rowErrors, setRowErrors] = useState(new Map<string, string>());
  const [busy, setBusy] = useState(new Set<string>());
  const field = useRef<HTMLTextAreaElement>(null);
  const key = selected ?? '';
  const draft = drafts.get(key) ?? '';
  const attachments = attached.get(key) ?? [];
  const holdsDraft = (id: string) => !!drafts.get(id)?.trim() || !!attached.get(id)?.length;
  const current = useRef(selected);
  useLayoutEffect(() => {
    current.current = selected;
  }, [selected]);

  const [filter, setFilter] = useState<string | null>();
  const [choice, setChoice] = useState<string | null>();

  const currentFilter = filter && !topics.some((t) => t.id === filter) ? undefined : filter;
  const destinationId = choice === undefined ? (currentFilter ?? null) : choice;
  const unavailable = !!destinationId && !topics.some((t) => t.id === destinationId);
  const filtered = currentFilter !== undefined;
  const visibleRows = filtered ? listed?.filter((row) => row.topicId === currentFilter) : listed;
  // A pairing request belongs to no Topic, so a filter hides it.
  const hidden =
    pairing.length +
    (listed?.filter((row) => row.topicId !== currentFilter && needsOwner(rowEntry(row))).length ??
      0);
  function changeFilter(id: string | null | undefined) {
    if (!holdsDraft('')) {
      setChoice(undefined);
    }
    setFilter(id);
  }
  const controls = {
    phone,
    rows: rows ?? [],
    topics,
    refresh,
    filter: changeFilter,
    choose: setChoice,
    start: (id: string | null) => {
      setFilter(id);
      homePage();
      setChoice(id);
    },
    settled: (row: ThreadSummary) => {
      setNote({ threadId: row.threadId, label: row.title });
      setUndoError(undefined);
      if (phone) {
        focusUndo.current = true;
        homePage();
      } else if (settledView) {
        void navigate({ search: { thread: selected } });
      }
    },
  };
  // Manual notes belong to this tab. Automatic notes follow the event order
  // across clients, even if two Threads settle in the same millisecond.
  const [note, setNote] = useState<{
    threadId: string;
    label: string;
    at?: string;
    sequence?: number;
  }>();
  const lastSequence = useRef<number>(undefined);
  const [undoError, setUndoError] = useState<string>();
  const focusUndo = useRef(false);
  const focusReturned = useRef<string>(undefined);
  const undoButton = useRef<HTMLButtonElement>(null);
  const undoHasFocus = useRef(false);
  const list = useRef<HTMLElement>(null);
  const noted = note && rows?.find((row) => row.threadId === note.threadId);
  const noteSettled =
    !!noted?.settledAt &&
    note?.sequence === noted.autoSettledSequence &&
    (note?.at === undefined || note.at === noted.settledAt);
  useEffect(() => {
    if (!rows) {
      return;
    }
    // Another client can return the Thread while Undo has focus. By this
    // effect the button is gone, so use the focus recorded before removal.
    if (settledView || inSettings) {
      // History navigation can unmount Undo without a blur event.
      undoHasFocus.current = false;
    } else if (note && !noted?.settledAt && undoHasFocus.current) {
      focusReturned.current = note.threadId;
      undoHasFocus.current = false;
    }
    const previous = lastSequence.current;
    let sequence = previous ?? 0;
    let newest: ThreadSummary | undefined;
    for (const row of rows) {
      if (row.autoSettledSequence !== undefined && row.autoSettledSequence > sequence) {
        sequence = row.autoSettledSequence;
        newest = row;
      }
    }
    lastSequence.current = sequence;
    // The initial snapshot establishes a baseline, including after reload.
    if (previous !== undefined && newest) {
      setNote({ threadId: newest.threadId, label: newest.title, sequence });
      setUndoError(undefined);
    } else if (note && note.sequence === undefined && note.at === undefined) {
      if (noted?.settledAt && noted.autoSettledSequence === undefined) {
        setNote({ ...note, at: noted.settledAt });
      }
    } else if (note && !noteSettled) {
      setNote(undefined);
      setUndoError(undefined);
    }
  }, [note, noted, noteSettled, rows, settledView, inSettings]);
  useEffect(() => {
    if (noteSettled && focusUndo.current) {
      focusUndo.current = false;
      undoButton.current?.focus();
    }
  }, [noteSettled]);
  useEffect(() => {
    const id = focusReturned.current;
    if (id === undefined || !rows) {
      return;
    }
    // A stale Undo succeeds without returning the Thread. Use the top bar
    // now instead of moving focus when another client returns it later.
    focusReturned.current = undefined;
    if (document.activeElement !== document.body && document.activeElement !== undoButton.current) {
      return;
    }
    const aside = list.current;
    const link = [...(aside?.querySelectorAll<HTMLElement>('.thread-row') ?? [])]
      .find((el) => el.dataset.thread === id)
      ?.querySelector('a');
    const bar = aside?.querySelector('.topbar');
    (
      link ?? bar?.querySelector<HTMLElement>(phone ? '.gear' : ':is(a, button):not(.phone)')
    )?.focus();
  }, [rows, phone]);
  async function undo() {
    if (!note) {
      return;
    }
    setUndoError(undefined);
    try {
      await editFiling({
        action: 'return',
        threadId: note.threadId,
        autoSettledSequence: note.sequence,
      });
      focusReturned.current = note.threadId;
      setNote((current) => (current === note ? undefined : current));
    } catch (error_) {
      setUndoError(explanation(error_));
    } finally {
      refresh();
    }
  }
  // A settled Thread that returns while open shows in the list, not the Settled view.
  const openSettled = open ? !!open.settledAt : undefined;
  const lastSettled = useRef({ selected, openSettled });
  useEffect(() => {
    const last = lastSettled.current;
    lastSettled.current = { selected, openSettled };
    if (settledView && last.selected === selected && last.openSettled && openSettled === false) {
      void navigate({ search: { thread: selected } });
    }
  }, [selected, openSettled, settledView, navigate]);
  useEffect(() => {
    if (filter !== currentFilter) {
      setFilter(undefined);
    }
  }, [filter, currentFilter]);
  const [pinned, setPinned] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const keepBottom = useRef(true);
  const latestReportId = view?.reports.at(-1)?.executionId;
  const ready = !!view;
  useEffect(() => {
    if (ready && !selected && window.matchMedia('(min-width:1024px)').matches) {
      field.current?.focus();
    }
  }, [selected, ready]);
  useLayoutEffect(() => {
    keepBottom.current = true;
    setPinned(false);
  }, [selected, latest?.inputId]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && !home && keepBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [
    live.text,
    latest?.runId,
    latest?.status,
    latestReportId,
    ready,
    home,
    inSettings,
    appearance.saved,
  ]);

  function updateDraft(value: string) {
    if (home && choice === undefined && value) {
      setChoice(destinationId);
    }
    setDrafts((old) => new Map(old).set(key, value));
    setErrors((old) => new Map(old).set(key, ''));
  }
  function updateAttachments(
    update: (old: ReadonlyArray<DraftAttachment>) => ReadonlyArray<DraftAttachment>,
  ) {
    if (home && choice === undefined) {
      setChoice(destinationId);
    }
    setAttached((old) => new Map(old).set(key, update(old.get(key) ?? [])));
    setErrors((old) => new Map(old).set(key, ''));
  }
  function homePage() {
    if (home && !inSettings && !inSchedules) {
      field.current?.focus();
    } else {
      if (!holdsDraft('')) {
        setChoice(undefined);
      }
      void navigate({ search: {} });
    }
  }
  async function act(action: 'send' | 'stop' | 'again', row?: ThreadSummary) {
    const id = row?.threadId ?? key;
    if (busy.has(id)) {
      return;
    }
    const report = row ? setRowErrors : setErrors;
    setRowErrors((old) => new Map(old).set(id, ''));
    setErrors((old) => new Map(old).set(id, ''));

    setBusy((old) => new Set(old).add(id));
    try {
      if (action === 'stop') {
        if (selected && latest) {
          await stopReply(selected, latest.runId);
        }
      } else if (row?.latest?.caller !== undefined) {
        // A Request runs again as its Caller's, never as the owner's message.
        await runRequestAgain(row.threadId, row.latest.inputId);
      } else {
        const target = id || chatId();
        if (!id && unavailable) {
          return;
        }
        // A file still being read when Send was pressed joins the draft later; keep it.
        const sent = new Set(attachments.map((attachment) => attachment.key));
        await startMessage({
          threadId: target,
          content: row
            ? storedContent(row.latest?.text ?? '', row.latest?.attachments ?? [])
            : draftContent(draft.trim(), attachments),
          topicId: id ? undefined : (destinationId ?? undefined),
        });
        if (!id) {
          setChoice(undefined);
          if (filtered && destinationId !== currentFilter) {
            setFilter(undefined);
          }
        }
        if (action === 'send') {
          const without = <T,>(old: Map<string, T>) => {
            const next = new Map(old);
            next.delete(id);
            return next;
          };
          setDrafts(without);
          setAttached((old) => {
            const left = (old.get(id) ?? []).filter((attachment) => !sent.has(attachment.key));
            return left.length ? new Map(old).set(id, left) : without(old);
          });
          if (!id && current.current === undefined) {
            await navigate({ search: { thread: target } });
          }
        }
      }
    } catch (error_) {
      report((old) => new Map(old).set(id, explanation(error_)));
    } finally {
      refresh();
      setBusy((old) => {
        const next = new Set(old);
        next.delete(id);
        return next;
      });
    }
  }
  async function answer(threadId: string, approvalId: string, given: ApprovalAnswer) {
    try {
      const continued = await answerApproval(threadId, approvalId, given);
      if (continued && threadId === current.current) {
        setFollowing({ run: continued.run, liveOutput: continued.runId });
      }
    } finally {
      refresh();
    }
  }
  // After answering from a row, focus goes to the nearest survivor once the
  // list shows the answer (DESIGN.md, "Accessibility").
  const answeredFromRow = useRef<{ threadId: string; approvalId: string; next?: string }>(
    undefined,
  );
  // A Run can finish after focus has already returned to its row. Remember
  // the neighbour before the next snapshot removes the focused element.
  const focusedRow = useRef<{ threadId: string; next?: string }>(undefined);
  function neighbourOf(threadId: string) {
    const shown = [...(list.current?.querySelectorAll<HTMLElement>('.thread-row') ?? [])];
    const at = shown.findIndex((el) => el.dataset.thread === threadId);
    return (shown[at + 1] ?? shown[at - 1])?.dataset.thread;
  }
  async function answerFromRow(row: ThreadSummary, approvalId: string, given: ApprovalAnswer) {
    const next = neighbourOf(row.threadId);
    await answer(row.threadId, approvalId, given);
    answeredFromRow.current = {
      threadId: row.threadId,
      approvalId,
      next,
    };
  }
  useEffect(() => {
    const answered = answeredFromRow.current;
    const target = answered ?? focusedRow.current;
    if (!target) {
      return;
    }
    const row = rows?.find((r) => r.threadId === target.threadId);
    if (answered) {
      if (
        row?.latest?.approvals?.some(
          ({ id, state }) => id === answered.approvalId && state === 'waiting',
        )
      ) {
        return;
      }
      answeredFromRow.current = undefined;
    } else if (!row?.autoSettledSequence || document.activeElement !== document.body) {
      return;
    }
    focusedRow.current = undefined;
    const rowsShown = [...(list.current?.querySelectorAll<HTMLElement>('.thread-row') ?? [])];
    const rowOf = (id?: string) => rowsShown.find((el) => el.dataset.thread === id);
    const survivor =
      rowOf(target.threadId)?.querySelector<HTMLElement>('.row-action') ??
      rowOf(target.threadId)?.querySelector('a') ??
      rowOf(target.next)?.querySelector('a') ??
      list.current?.querySelector<HTMLElement>(phone ? '.topbar .gear' : '.topbar :is(a, button)');
    survivor?.focus();
  }, [rows, phone]);
  const count =
    pairing.length +
    (listed?.filter((row) => row.threadId !== selected && needsOwner(rowEntry(row))).length ?? 0);
  const first = home && rows?.length === 0;
  const title = open?.title ?? (home || ready ? 'New Thread' : 'Loading Thread…');
  const state = live.waiting ? undefined : live.text && active === 'thinking' ? 'replying' : active;
  const waiting = !state && (live.waiting || latest?.status === 'waiting');
  // A Run can stay active while the owner reads another Thread.
  const [picks, setPicks] = useState(
    new Map<string, { state: 'thinking' | 'replying' | 'waiting.approval'; phrase: string }>(),
  );
  const visible = latest ?? open?.latest;
  const visibleState =
    state ??
    activeState(visible) ??
    (waiting || visible?.status === 'waiting' ? 'waiting.approval' : undefined);
  const picked = visible && picks.get(visible.runId);
  if (visible && visibleState && picked?.state !== visibleState) {
    setPicks(
      new Map(picks).set(visible.runId, {
        state: visibleState,
        phrase: phraseFor(settings?.phrases ?? emptyPhrases, visibleState),
      }),
    );
  }
  useEffect(() => {
    if (!rows) {
      return;
    }
    const activeIds = new Set(
      rows.flatMap(({ latest: entry }) =>
        entry && (activeState(entry) || entry.status === 'waiting') ? [entry.runId] : [],
      ),
    );
    setPicks((previous) => {
      const remaining = new Map(previous);
      for (const id of previous.keys()) {
        if (!activeIds.has(id)) {
          remaining.delete(id);
        }
      }
      return remaining.size === previous.size ? previous : remaining;
    });
  }, [rows]);
  const phrase = picked?.phrase;
  const cover = loginEnded && <LoginCover onLoggedIn={refresh} />;
  if (appearance.saved === null || settingsView === 'theme') {
    return (
      <>
        <ThemeChooser
          destination={destination}
          key={appearance.saved ? 'edit' : 'setup'}
          thread={selected}
          saved={appearance.saved ?? null}
          save={appearance.save}
          temporary={appearance.temporary}
          identity={identity}
        />
        {cover}
      </>
    );
  }
  const section = settingsView === 'index' ? (phone ? undefined : 'identity') : settingsView;
  const warning = appearance.temporary && (
    <Notice text="This browser couldn't save your theme. It applies until you reload." />
  );
  const listVisible = !phone || (inSettings ? !section : home);
  const needYou = pairing.length + (listed?.filter((row) => needsOwner(rowEntry(row))).length ?? 0);
  const goCallers = (next: CallersPlace) =>
    void navigate({ search: { thread: selected, settings: 'callers', ...next } });
  function openSettings() {
    void navigate({
      search: { thread: selected, settings: phone ? 'index' : (section ?? 'identity') },
    });
  }
  const gear = (
    <Button className="gear" aria-label="Settings" data-open={inSettings} onClick={openSettings}>
      <Gear />
    </Button>
  );
  const status =
    state === 'replying' && latest
      ? { ...latest, status: 'replying' as const }
      : waiting && latest
        ? { ...latest, status: 'waiting' as const }
        : latest;
  // Delivered reports sit after the exchange they followed. Once one follows
  // the latest Run, that Run's Send again goes, as for anything newer.
  const reports = view?.reports ?? [];
  const reportFollows = latest !== undefined && reports.at(-1)?.afterInput === latest.inputId;
  const reportsAfter = (inputId: string | null) =>
    identity &&
    reports
      .filter((report) => report.afterInput === inputId)
      .map((report) => (
        <ReportEntry key={report.executionId} report={report} identity={identity} />
      ));
  const header = identity && (
    <>
      <AgentAvatar identity={identity} size={22} />
      <strong>{title}</strong>
      <Status
        entry={status ?? open?.latest}
        phrase={phrase}
        settledAt={open?.settledAt}
        reportedAt={open?.report?.deliveredAt}
      />
    </>
  );
  const threadsBar = (
    <div className="topbar">
      <Link
        className="threads-link"
        to="/chat"
        search={{ thread: selected, settings: undefined, settled: undefined }}
        activeOptions={{ explicitUndefined: true }}
        aria-label={needYou ? `Threads, ${needYou} need you` : 'Threads'}
      >
        <Back />
        Threads
        {needYou > 0 && <span className="count">{needYou > 9 ? '9+' : needYou}</span>}
      </Link>
      <Button className="desktop new-thread" onClick={homePage}>
        New Thread
      </Button>
      {gear}
    </div>
  );
  const foot = (
    <div className="list-foot">
      {note && noteSettled && (
        <p className="settled-note">
          <span>{note.label}</span>
          <span> settled.</span>
          <Button ref={undoButton} className="undo" onClick={() => void undo()}>
            Undo
          </Button>
        </p>
      )}
      {undoError && <Notice text={undoError} />}
      {/* Schedules and Settled are peers on one row (DESIGN.md, "The way in"). */}
      <div className="foot-entries">
        <Link
          className="settled-entry schedules-entry"
          to="/chat"
          search={placeSearch(selected, {})}
          aria-label={
            schedulesWaiting > 0 ? `Schedules, ${schedulesWaiting} need you` : 'Schedules'
          }
        >
          <TopicIcon name="calendar" />
          <span>Schedules</span>
          {schedulesWaiting > 0 && (
            <span className="count">{schedulesWaiting > 9 ? '9+' : schedulesWaiting}</span>
          )}
          <TopicIcon name="chevron" />
        </Link>
        {settledRows.length > 0 && (
          <Link className="settled-entry" to="/chat" search={{ thread: selected, settled: true }}>
            <span>Settled</span> <span>{settledRows.length}</span>
            <TopicIcon name="chevron" />
          </Link>
        )}
      </div>
    </div>
  );
  return (
    <>
      <main
        className="chat"
        ref={destination}
        tabIndex={-1}
        data-home={inSettings ? undefined : home}
        data-first={!inSettings && first}
        data-settings={inSettings ? (section ? 'section' : 'index') : undefined}
        data-schedules={inSchedules ? (schedulePageOpen ? 'page' : 'list') : undefined}
      >
        <aside
          ref={list}
          onFocusCapture={(event) => {
            undoHasFocus.current = event.target === undoButton.current;
            const threadId = event.target.closest<HTMLElement>('.thread-row')?.dataset.thread;
            focusedRow.current =
              threadId && !settledView ? { threadId, next: neighbourOf(threadId) } : undefined;
          }}
          onBlurCapture={() => {
            undoHasFocus.current = false;
            focusedRow.current = undefined;
          }}
        >
          {inSettings ? (
            <>
              {threadsBar}
              {listVisible && warning}
              <SettingsIndex
                theme={appearance.saved?.theme}
                state={agentSettings}
                policy={policy}
                callers={callers}
                open={phone ? undefined : section}
                thread={selected}
                login={login}
              />
            </>
          ) : inSchedules ? (
            <>
              {threadsBar}
              {warning}
              <ScheduleList
                schedules={scheduleState.data?.schedules}
                open={phone ? undefined : place.schedule}
                thread={selected}
              />
              {scheduleState.error && <Notice text={scheduleState.error} />}
            </>
          ) : settledView ? (
            <>
              {threadsBar}
              {listVisible && warning}
              {rows ? (
                <ThreadList
                  settled
                  heading={
                    <h2 className="settings-title settled-title">
                      Settled <small>{settledRows.length}</small>
                    </h2>
                  }
                  empty={<p className="empty-list">No settled Threads.</p>}
                  rows={settledRows}
                  topics={[]}
                  selected={selected}
                  busy={busy}
                  errors={rowErrors}
                  retry={(row) => void act('again', row)}
                />
              ) : (
                !error && <p className="loading">Loading Threads…</p>
              )}
            </>
          ) : (
            <>
              {identity && (
                <div className="topbar">
                  {filtered ? (
                    <TopicBack clear={() => changeFilter(undefined)} count={hidden} />
                  ) : (
                    <>
                      <AgentAvatar identity={identity} size={24} />
                      <span>{identity.name}</span>
                    </>
                  )}
                  <Button className="desktop new-thread" onClick={homePage}>
                    New Thread
                  </Button>
                  {gear}
                </div>
              )}
              {rows && (!first || topics.length > 0) && (
                <TopicFilter controls={controls} filter={currentFilter} />
              )}
              {filtered && !visibleRows?.length && (
                <p className="empty-list">No Threads here yet.</p>
              )}
              {listVisible && warning}
              {visibleRows ? (
                <ThreadList
                  rows={visibleRows}
                  topics={filtered ? [] : topics}
                  selected={selected}
                  pairing={filtered ? [] : pairing}
                  review={(id) => goCallers({ pairing: id })}
                  busy={busy}
                  errors={rowErrors}
                  retry={(row) => void act('again', row)}
                  answer={answerFromRow}
                  name={identity?.name}
                  phone={phone}
                />
              ) : (
                !error && <p className="loading">Loading Threads…</p>
              )}
              {first && !filtered && (
                <p className="desktop empty-list">Your Threads will appear here.</p>
              )}
              {foot}
            </>
          )}
        </aside>
        <div className="page" data-live={!!state}>
          {/* An on-demand page shows nothing until its code arrives. */}
          <Suspense fallback={null}>
            {section === 'policy' && (
              <PolicyPage
                policy={policy}
                phone={phone}
                thread={selected}
                name={identity?.name ?? 'the Agent'}
                request={
                  draftTool === undefined
                    ? undefined
                    : {
                        tool: draftTool,
                        principal:
                          draftCaller !== undefined
                            ? { caller: draftCaller }
                            : draftSchedule === undefined
                              ? 'owner'
                              : { schedule: draftSchedule },
                      }
                }
                onRequestOpened={() =>
                  void navigate({
                    search: { thread: selected, settings: 'policy' },
                    replace: true,
                  })
                }
              />
            )}
            {section === 'callers' && (
              <CallersPage
                state={callers}
                place={{ pairing: pairingSearch, caller: callerSearch }}
                phone={phone}
                thread={selected}
                name={identity?.name ?? 'the Agent'}
                go={goCallers}
              />
            )}
            {section && section !== 'policy' && section !== 'callers' && (
              <SectionPage
                key={section}
                section={section}
                state={agentSettings}
                phone={phone}
                thread={selected}
              />
            )}
            {schedulePageOpen && identity && (
              <ScheduleRegion
                place={place}
                state={scheduleState}
                drafts={scheduleDrafts}
                thread={selected}
                phone={phone}
                name={identity.name}
                go={goSchedule}
              />
            )}
          </Suspense>
          {!inSettings && !schedulePageOpen && error && <Notice text={error} />}
          {!inSettings && !schedulePageOpen && identity && (
            <>
              {(!home || first) && (
                <div
                  className="reading"
                  ref={scroll}
                  onScroll={(event) => {
                    const el = event.currentTarget;
                    keepBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                    const top = heading.current?.getBoundingClientRect().bottom;
                    setPinned(
                      top !== undefined &&
                        top <
                          el.getBoundingClientRect().top +
                            (window.matchMedia('(min-width:1024px)').matches ? 102 : 84),
                    );
                  }}
                >
                  {first ? (
                    <Welcome
                      identity={identity}
                      choose={(value) => {
                        updateDraft(value);
                        field.current?.focus();
                      }}
                    />
                  ) : (
                    <div className="column">
                      <header>
                        <AgentAvatar identity={identity} size={36} />
                        <h1 ref={heading}>{title}</h1>
                        <Status
                          entry={status ?? open?.latest}
                          phrase={phrase}
                          settledAt={open?.settledAt}
                          reportedAt={open?.report?.deliveredAt}
                        />
                        {open && (
                          <ThreadFiling key={open.threadId} controls={controls} row={open} />
                        )}
                      </header>
                      {reportsAfter(null)}
                      {view?.transcript.map((entry) => (
                        <Fragment key={entry.inputId}>
                          <div className="exchange">
                            {entry.caller === undefined ? (
                              <OwnerMessage entry={entry} />
                            ) : (
                              <RequestFold
                                entry={entry}
                                caller={entry.caller}
                                newest={entry === latest}
                              />
                            )}
                            <Reply
                              identity={identity}
                              entry={entry}
                              asked={askedFor(entry)}
                              liveText={entry === latest ? live.text : undefined}
                              pending={busy.has(key)}
                              again={
                                entry === latest && open && !reportFollows
                                  ? () => void act('again', open)
                                  : undefined
                              }
                              answer={
                                selected
                                  ? (approvalId, given) => answer(selected, approvalId, given)
                                  : undefined
                              }
                            />
                          </div>
                          {reportsAfter(entry.inputId)}
                        </Fragment>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {home && !first && (
                <header className="desktop new-title">
                  <AgentAvatar identity={identity} size={36} />
                  <h1>New Thread</h1>
                  <Status />
                </header>
              )}
              {!home && (
                <div className="pinned" data-pinned={pinned}>
                  <Button
                    className="back phone"
                    aria-label={count ? 'Threads, ' + count + ' need you' : 'Threads'}
                    onClick={
                      open?.settledAt
                        ? () => void navigate({ search: { settled: true } })
                        : homePage
                    }
                  >
                    <svg width="20" height="22" aria-hidden="true" viewBox="0 0 20 22">
                      <path d="m14 3-8 8 8 8" stroke="currentColor" strokeWidth="2" fill="none" />
                    </svg>
                    {count > 0 && <span>{count > 9 ? '9+' : count}</span>}
                  </Button>
                  {pinned && (
                    <div className="pinned-header" aria-hidden="true">
                      {header}
                    </div>
                  )}
                  {open && <ThreadMenu key={open.threadId} controls={controls} row={open} />}
                </div>
              )}
              <Composer
                destination={
                  home && (
                    <DestinationPicker
                      controls={controls}
                      id={destinationId}
                      disabled={busy.has(key)}
                    />
                  )
                }
                preventSend={home && unavailable}
                field={field}
                name={identity.name}
                draft={draft}
                onDraft={updateDraft}
                draftKey={key}
                attachments={attachments}
                onAttachments={updateAttachments}
                onSend={() => void act('send')}
                onStop={() => void act('stop')}
                pending={!ready || busy.has(key)}
                active={state ?? (waiting ? 'waiting' : undefined)}
                error={
                  home && unavailable
                    ? 'This Topic is unavailable. Choose a destination before sending.'
                    : errors.get(key) || rowErrors.get(key)
                }
                home={home && phone}
                returns={!!open?.settledAt}
              />
            </>
          )}
          {!listVisible && warning}
        </div>
      </main>
      {cover}
    </>
  );
}
