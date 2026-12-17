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
import { useEffect, useRef, useState } from 'react';
import type { ScheduleView } from '../../schedule-api.ts';
import { Notice } from '../chat/composer.tsx';
import { TopicIcon } from '../chat/topic-icon.tsx';
import { explanation } from '../chat/use-threads.ts';
import { changeSchedule } from './use-schedules.ts';

type Panel = 'menu' | 'pause' | 'delete';

/**
 * A Schedule's menu (DESIGN.md, "The menu"): the Topic popover at desktop
 * width and the bottom drawer on a phone, with Pause or Resume and Delete,
 * each confirmed in the same overlay but Resume.
 */
export function ScheduleMenu({
  schedule,
  phone,
  changed,
  deleted,
}: {
  readonly schedule: ScheduleView;
  readonly phone: boolean;
  /** Called after a change, to read the Schedules again. */
  readonly changed: () => void;
  /** Called once the Schedule is deleted, to leave its page. */
  readonly deleted: () => void;
}) {
  const [panel, setPanel] = useState<Panel>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const body = useRef<HTMLDivElement>(null);
  const name = schedule.definition.name;
  useEffect(() => {
    if (panel) {
      body.current
        ?.querySelector<HTMLElement>(panel === 'menu' ? 'button' : '.topic-dismiss')
        ?.focus();
    }
  }, [panel]);
  function show(next?: Panel) {
    setError(undefined);
    setPanel(next);
  }
  async function act(action: 'pause' | 'resume' | 'delete') {
    setPending(true);
    setError(undefined);
    try {
      await changeSchedule({ action, scheduleId: schedule.id });
      show();
      if (action === 'delete') {
        deleted();
      }
    } catch (error_) {
      setError(explanation(error_));
    } finally {
      setPending(false);
      changed();
    }
  }
  const title =
    panel === 'pause' ? `Pause ${name}?` : panel === 'delete' ? `Delete ${name}?` : name;
  const content = (
    <div className="topic-body" ref={body}>
      {panel === 'menu' && (
        <>
          {schedule.status === 'paused' ? (
            <Button className="topic-choice" disabled={pending} onClick={() => void act('resume')}>
              <TopicIcon name="resume" />
              Resume Schedule
            </Button>
          ) : (
            <Button className="topic-choice" disabled={pending} onClick={() => show('pause')}>
              <TopicIcon name="pause" />
              Pause Schedule
            </Button>
          )}
          <Button className="topic-choice" disabled={pending} onClick={() => show('delete')}>
            <TopicIcon name="remove" />
            Delete Schedule
          </Button>
        </>
      )}
      {panel === 'pause' && (
        <>
          <p>You can resume it from Schedules.</p>
          <Button
            className="solid"
            disabled={pending}
            data-agent-confirm="Pause Schedule"
            onClick={() => void act('pause')}
          >
            Pause Schedule
          </Button>
          <Button className="topic-dismiss" disabled={pending} onClick={() => show()}>
            Keep running
          </Button>
        </>
      )}
      {panel === 'delete' && (
        <>
          <p>Future runs will stop. Past reports stay in {schedule.destinationTitle}.</p>
          <Button
            className="solid"
            disabled={pending}
            data-agent-confirm="Delete Schedule"
            onClick={() => void act('delete')}
          >
            Delete Schedule
          </Button>
          <Button className="topic-dismiss" disabled={pending} onClick={() => show()}>
            Keep {name}
          </Button>
        </>
      )}
      {error && <Notice text={error} />}
    </div>
  );
  const shared = {
    open: !!panel,
    onOpenChange: (open: boolean) => {
      if (!pending) {
        show(open ? 'menu' : undefined);
      }
    },
  };
  const trigger = {
    'aria-label': `${name} menu`,
    className: 'topic-trigger schedule-menu',
    children: <TopicIcon name="more" />,
  };
  if (phone) {
    return (
      <Drawer {...shared} side="bottom">
        <DrawerTrigger {...trigger} />
        <DrawerBackdrop className="topic-scrim" />
        <DrawerContent className="topic-popup topic-sheet">
          <div className="topic-grabber" />
          <DrawerTitle className="topic-title">{title}</DrawerTitle>
          {content}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover {...shared} modal>
      <PopoverTrigger {...trigger} />
      <PopoverContent
        className="topic-popup topic-popover"
        align="end"
        side="bottom"
        sideOffset={8}
      >
        <PopoverArrow className="topic-pointer" />
        <PopoverTitle className="topic-title">{title}</PopoverTitle>
        {content}
      </PopoverContent>
    </Popover>
  );
}
