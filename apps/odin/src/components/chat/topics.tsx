import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Textarea } from '@ui-sdk/react/textarea';
import type { ThreadSummary, Topic } from '@odin/core';
import { Button } from '@ui-sdk/react/button';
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
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Back } from '../settings/glyphs.tsx';
import { TopicIcon } from './topic-icon.tsx';
import { editFiling, explanation } from './use-threads.ts';
import { Notice } from './composer.tsx';
import { activeState } from './status.tsx';

type Destination = string | null;
interface Controls {
  readonly phone: boolean;
  readonly topics: ReadonlyArray<Topic>;
  readonly rows: ReadonlyArray<ThreadSummary>;
  readonly refresh: () => void;
  readonly start: (id: Destination) => void;
  readonly filter: (id: Destination | undefined) => void;
  readonly choose: (id: Destination) => void;
  /** Called once the server has settled a Thread from its menu. */
  readonly settled: (row: ThreadSummary) => void;
}
type Panel =
  | { kind: 'filter' }
  | { kind: 'draft'; id: Destination }
  | { kind: 'manage' | 'remove'; topic: Topic; count: number }
  | { kind: 'thread'; row: ThreadSummary; focus?: 'rename' }
  | { kind: 'move'; row: ThreadSummary }
  | { kind: 'renameThread'; row: ThreadSummary }
  | { kind: 'rename'; topic: Topic }
  | { kind: 'create'; forDraft?: boolean; row?: ThreadSummary };

function heading(panel: Panel) {
  switch (panel.kind) {
    case 'draft':
      return 'Topic for new Thread';
    case 'filter':
      return 'Show Threads';
    case 'manage':
      return panel.topic.name;
    case 'thread':
      return panel.row.title;
    case 'move':
      return 'Move to Topic';
    case 'create':
      return 'New Topic';
    case 'rename':
      return 'Rename Topic';
    case 'renameThread':
      return 'Rename Thread';
    case 'remove':
      return 'Remove ' + panel.topic.name + '?';
  }
}
interface MenuProps {
  readonly controls: Controls;
  readonly initial: Panel;
  readonly label: string;
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly className?: string;
}

// A title is one line: each break Unicode makes mandatory, as a paste brings, becomes a space.
const lineBreaks = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;

type Picker = Extract<Panel, { kind: 'draft' | 'filter' | 'move' }>;
interface ChoiceProps {
  readonly controls: Controls;
  readonly current: Picker;
  readonly pending: boolean;
  readonly show: (panel?: Panel) => void;
  readonly save: (apply: () => Promise<void | string>) => Promise<void>;
}
function Choices({ controls, current, pending, show, save }: ChoiceProps) {
  const { topics, rows } = controls;
  const selected =
    current.kind === 'draft'
      ? current.id
      : current.kind === 'move'
        ? current.row.topicId
        : undefined;
  const filter = current.kind === 'filter';
  function select(id: Destination) {
    if (current.kind === 'move') {
      const { threadId, topicId: from } = current.row;
      void save(() => editFiling({ action: 'move', threadId, from, topicId: id }));
      return;
    }
    if (filter) {
      controls.filter(id);
    } else {
      controls.choose(id);
    }
    show();
  }
  function choice(topic: Topic | null) {
    const id = topic?.id ?? null;
    const name = topic?.name ?? 'Unfiled';
    // Settled Threads are filed too, so removing the Topic moves them as well.
    const filed = rows.filter((row) => row.topicId === id);
    const count = filed.filter((row) => !row.settledAt).length;
    return (
      <div className="topic-option" key={id ?? ''}>
        <Button
          disabled={pending}
          className="topic-choice"
          aria-label={(filter ? 'Show ' : '') + name}
          aria-pressed={selected === id}
          onClick={() => select(id)}
        >
          <TopicIcon name={topic ? 'folder' : 'inbox'} />
          <span>{name}</span>
          {filter && <small>{count}</small>}
          {selected === id && <TopicIcon name="check" />}
        </Button>
        {filter && topic && (
          <>
            <Button
              className="topic-start"
              aria-label={'New Thread in ' + name}
              onClick={() => {
                show();
                controls.start(id);
              }}
            >
              New Thread
            </Button>
            <Button
              aria-label={'Manage ' + name}
              className="topic-more"
              onClick={() => show({ kind: 'manage', topic, count: filed.length })}
            >
              <TopicIcon name="more" />
            </Button>
          </>
        )}
      </div>
    );
  }
  return (
    <>
      {filter && (
        <Button
          className="topic-choice"
          aria-pressed="true"
          onClick={() => {
            controls.filter(undefined);
            show();
          }}
        >
          <TopicIcon name="stack" />
          <span>All Threads</span>
          <TopicIcon name="check" />
        </Button>
      )}
      {choice(null)}
      {topics.map(choice)}
      <Button
        className="topic-choice topic-new"
        disabled={pending}
        onClick={() =>
          show({
            kind: 'create',
            forDraft: current.kind === 'draft',
            row: current.kind === 'move' ? current.row : undefined,
          })
        }
      >
        <TopicIcon name="plus" />
        New Topic
      </Button>
    </>
  );
}
// Settle Thread stays readable while a Run runs, so its reason can follow it.
function SettleItem({
  running,
  pending,
  settle,
}: {
  readonly running: boolean;
  readonly pending: boolean;
  readonly settle: () => void;
}) {
  const reason = useId();
  return (
    <Button
      disabled={pending || running}
      focusableWhenDisabled={running}
      aria-describedby={running ? reason : undefined}
      className="topic-choice settle-item"
      data-off={running}
      onClick={settle}
    >
      <TopicIcon name="settle" />
      <span>
        Settle Thread
        {running && (
          <small id={reason} aria-hidden="true">
            You can settle it when the reply finishes
          </small>
        )}
      </span>
    </Button>
  );
}
function Menu({ controls, initial, label, children, disabled, className }: MenuProps) {
  const [panel, setPanel] = useState<Panel>();
  const [error, setError] = useState<string>();
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const { phone, refresh } = controls;
  function show(next?: Panel) {
    setError(undefined);
    if (next?.kind === 'rename' || next?.kind === 'create') {
      setName(next.kind === 'rename' ? next.topic.name : '');
    }
    if (next?.kind === 'renameThread') {
      setName(next.row.title);
    }
    setPanel(next);
  }
  useEffect(() => {
    if (panel) {
      const el = body.current;
      if (panel.kind === 'renameThread') {
        const field = el?.querySelector('textarea');
        field?.focus();
        field?.select();
        return;
      }
      el?.querySelector<HTMLElement>(
        panel.kind === 'remove'
          ? '.topic-dismiss'
          : panel.kind === 'thread' && panel.focus
            ? '.rename-thread'
            : 'input,button:not(:disabled)',
      )?.focus();
    }
  }, [panel]);
  /** Applies an edit, then shows `next`, or closes the menu when there is none. */
  async function save(apply: () => Promise<void | string>, next?: Panel) {
    setPending(true);
    setError(undefined);
    try {
      await apply();
      show(next);
    } catch (error_) {
      setError(explanation(error_));
    } finally {
      setPending(false);
      refresh();
    }
  }
  function actions(current: Panel) {
    switch (current.kind) {
      case 'filter':
      case 'draft':
      case 'move': {
        return (
          <Choices
            current={current}
            controls={controls}
            pending={pending}
            show={show}
            save={save}
          />
        );
      }
      case 'thread': {
        const row = controls.rows.find((r) => r.threadId === current.row.threadId) ?? current.row;
        const { threadId, pinned } = row;
        const filing = (
          <>
            <Button
              disabled={pending}
              className="topic-choice rename-thread"
              onClick={() => show({ kind: 'renameThread', row })}
            >
              <TopicIcon name="rename" />
              Rename Thread
            </Button>
            <Button
              disabled={pending}
              className="topic-choice"
              onClick={() => show({ kind: 'move', row })}
            >
              <TopicIcon name="folder" />
              Move to Topic
            </Button>
          </>
        );
        if (row.settledAt) {
          return (
            <>
              {filing}
              <Button
                disabled={pending}
                className="topic-choice"
                onClick={() => void save(() => editFiling({ action: 'return', threadId }))}
              >
                <TopicIcon name="return" />
                Return to Threads
              </Button>
            </>
          );
        }
        return (
          <>
            <Button
              disabled={pending}
              className="topic-choice"
              onClick={() =>
                void save(() => editFiling({ action: 'pin', threadId, pinned: !pinned }))
              }
            >
              <TopicIcon name="pin" />
              {pinned ? 'Unpin Thread' : 'Pin Thread'}
            </Button>
            {filing}
            <SettleItem
              running={!!activeState(row.latest) || row.latest?.status === 'waiting'}
              pending={pending}
              settle={() =>
                void save(async () => {
                  await editFiling({ action: 'settle', threadId });
                  controls.settled(row);
                })
              }
            />
          </>
        );
      }
      case 'manage':
        return (
          <>
            <Button
              className="topic-choice"
              onClick={() => show({ kind: 'rename', topic: current.topic })}
            >
              <TopicIcon name="rename" />
              Rename Topic
            </Button>
            <Button className="topic-choice" onClick={() => show({ ...current, kind: 'remove' })}>
              <TopicIcon name="remove" />
              Remove Topic
            </Button>
          </>
        );
      case 'remove': {
        const { topic, count } = current;
        return (
          <>
            <p>
              {count === 1 ? '1 Thread' : count + ' Threads'} will move to Unfiled. History and pins
              will stay intact.
            </p>
            <Button
              disabled={pending}
              className="solid"
              data-agent-confirm="Remove Topic"
              onClick={() =>
                void save(() =>
                  editFiling({ action: 'remove', topicId: topic.id, revision: topic.revision }),
                )
              }
            >
              Remove Topic
            </Button>
            <Button className="topic-dismiss" disabled={pending} onClick={() => show()}>
              Keep {topic.name}
            </Button>
          </>
        );
      }
      case 'renameThread': {
        const row = controls.rows.find((r) => r.threadId === current.row.threadId) ?? current.row;
        const title = name.trim();
        const back = (saved: string) =>
          ({ kind: 'thread', row: { ...row, title: saved }, focus: 'rename' }) as const;
        const submit = () => {
          if (!title || pending) {
            return;
          }
          if (title === row.title) {
            show(back(row.title));
            return;
          }
          void save(
            () => editFiling({ action: 'renameThread', threadId: row.threadId, title }),
            back(title),
          );
        };
        return (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Field className="setting" invalid={error ? true : undefined}>
              <FieldLabel>Thread title</FieldLabel>
              <Textarea
                autoResize
                rows={1}
                value={name}
                readOnly={pending}
                onValueChange={(value) => {
                  setName(value.replaceAll(lineBreaks, ' '));
                  setError(undefined);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
            </Field>
            <Button
              type="submit"
              className="solid"
              disabled={!title || pending}
              focusableWhenDisabled={pending}
            >
              Save title
            </Button>
            <Button
              type="button"
              className="topic-dismiss"
              disabled={pending}
              onClick={() => show(back(row.title))}
            >
              Discard
            </Button>
          </form>
        );
      }
      case 'rename':
      case 'create': {
        const submit = () =>
          void save(async () => {
            if (current.kind === 'rename') {
              await editFiling({
                action: 'rename',
                topicId: current.topic.id,
                revision: current.topic.revision,
                name,
              });
              return;
            }
            const topicId = await editFiling({ action: 'create', name });
            if (!topicId) {
              return;
            }
            if (current.forDraft) {
              controls.choose(topicId);
            }
            if (current.row) {
              const { threadId, topicId: from } = current.row;
              try {
                await editFiling({ action: 'move', threadId, from, topicId });
              } catch (error_) {
                show({ kind: 'move', row: current.row });
                throw new Error('Topic created. ' + explanation(error_), { cause: error_ });
              }
            }
          });
        return (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim() && !pending) {
                submit();
              }
            }}
          >
            <Field className="setting" invalid={error ? true : undefined}>
              <FieldLabel>Topic name</FieldLabel>
              <Input
                value={name}
                disabled={pending}
                onValueChange={(value) => {
                  setName(value);
                  setError(undefined);
                }}
              />
            </Field>
            <Button type="submit" className="solid" disabled={!name.trim() || pending}>
              {current.kind === 'rename' ? 'Save name' : 'Create Topic'}
            </Button>
            <Button
              type="button"
              className="topic-dismiss"
              disabled={pending}
              onClick={() => show()}
            >
              Discard
            </Button>
          </form>
        );
      }
    }
  }
  const title = heading(panel ?? initial);
  const content = (
    <div className="topic-body" ref={body}>
      {panel && actions(panel)}
      {error && <Notice text={error} />}
    </div>
  );
  const shared = {
    open: !!panel,
    onOpenChange: (open: boolean) => {
      if (!pending) {
        show(open ? initial : undefined);
      }
    },
  };
  const trigger = {
    'aria-label': label,
    disabled,
    className: 'topic-trigger ' + (className ?? ''),
  };
  if (phone) {
    return (
      <Drawer {...shared} side="bottom">
        <DrawerTrigger {...trigger}>{children}</DrawerTrigger>
        <DrawerBackdrop className="topic-scrim" />
        <DrawerContent className="topic-popup topic-sheet">
          <div className="topic-grabber" />
          <DrawerTitle className="topic-title" data-thread={panel?.kind === 'thread'}>
            {title}
          </DrawerTitle>
          {content}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover {...shared} modal>
      <PopoverTrigger {...trigger}>{children}</PopoverTrigger>
      <PopoverContent
        className="topic-popup topic-popover"
        align={initial.kind === 'thread' ? 'end' : 'start'}
        side={initial.kind === 'draft' ? 'top' : 'bottom'}
        sideOffset={8}
      >
        <PopoverArrow className="topic-pointer" />
        <PopoverTitle className="topic-title" data-thread={panel?.kind === 'thread'}>
          {title}
        </PopoverTitle>
        {content}
      </PopoverContent>
    </Popover>
  );
}

export function TopicFilter({
  controls,
  filter,
}: {
  readonly controls: Controls;
  readonly filter: Destination | undefined;
}) {
  const { rows, topics } = controls;
  if (filter === undefined) {
    return (
      <div className="topic-nav">
        <Menu controls={controls} label="All Threads" initial={{ kind: 'filter' }}>
          All Threads
          <TopicIcon name="down" />
        </Menu>
        <Menu
          className="topic-new"
          controls={controls}
          label="New Topic"
          initial={{ kind: 'create' }}
        >
          <TopicIcon name="plus" />
          New Topic
        </Menu>
      </div>
    );
  }
  const topic = topics.find((t) => t.id === filter);
  return (
    <div className="topic-nav">
      <strong>{topic?.name ?? 'Unfiled'}</strong>
      {topic && (
        <Menu
          controls={controls}
          className="topic-more"
          label={'Manage ' + topic.name}
          initial={{
            kind: 'manage',
            topic,
            count: rows.filter((row) => row.topicId === filter).length,
          }}
        >
          <TopicIcon name="more" />
        </Menu>
      )}
    </div>
  );
}

export function TopicBack({
  clear,
  count,
}: {
  readonly clear: () => void;
  readonly count: number;
}) {
  return (
    <Button
      className="threads-link"
      aria-label={count ? 'All Threads, ' + count + ' need you' : 'All Threads'}
      onClick={clear}
    >
      <Back />
      Threads{count > 0 && <span className="count">{count > 9 ? '9+' : count}</span>}
    </Button>
  );
}

export function DestinationPicker({
  controls,
  id,
  row,
  disabled,
}: {
  readonly controls: Controls;
  readonly id: Destination;
  readonly row?: ThreadSummary;
  readonly disabled?: boolean;
}) {
  const name =
    id === null
      ? 'Unfiled'
      : (controls.topics.find((topic) => topic.id === id)?.name ?? 'Choose Topic');
  return (
    <Menu
      controls={controls}
      className="topic-destination"
      label={(row ? 'Move to Topic: ' : 'Topic for new Thread: ') + name}
      initial={row ? { kind: 'move', row } : { kind: 'draft', id }}
      disabled={disabled}
    >
      <TopicIcon name={id ? 'folder' : 'inbox'} />
      <span>{name}</span>
      <TopicIcon name="down" />
    </Menu>
  );
}

export function ThreadMenu({
  controls,
  row,
}: {
  readonly controls: Controls;
  readonly row: ThreadSummary;
}) {
  return (
    <Menu
      controls={controls}
      className="thread-menu"
      label="Thread menu"
      initial={{ kind: 'thread', row }}
    >
      <TopicIcon name="more" />
    </Menu>
  );
}

export function ThreadFiling({
  controls,
  row,
}: {
  readonly controls: Controls;
  readonly row: ThreadSummary;
}) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  async function changePin() {
    setError(undefined);
    setPending(true);
    try {
      await editFiling({ action: 'pin', threadId: row.threadId, pinned: !row.pinned });
    } catch (error_) {
      setError(explanation(error_));
    } finally {
      setPending(false);
      controls.refresh();
    }
  }
  return (
    <>
      <div className="topic-meta">
        <DestinationPicker controls={controls} id={row.topicId} row={row} />
        {!row.settledAt && (
          <Button disabled={pending} onClick={() => void changePin()}>
            <TopicIcon name="pin" />
            {row.pinned ? 'Unpin' : 'Pin'}
          </Button>
        )}
      </div>
      {error && <Notice text={error} />}
    </>
  );
}
