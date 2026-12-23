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
import type { ReactNode } from 'react';

/**
 * A button's actions or its confirmation, in the Topic popover at desktop
 * width and the bottom sheet on a phone (DESIGN.md, "The menu").
 */
export function ActionPopup({
  phone,
  title,
  open,
  onOpenChange,
  trigger,
  align = 'end',
  children,
}: {
  readonly phone: boolean;
  readonly title: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trigger: {
    readonly 'aria-label'?: string;
    readonly className: string;
    readonly children: ReactNode;
  };
  /** The side of the trigger the popover lines up with. */
  readonly align?: 'start' | 'end';
  readonly children: ReactNode;
}) {
  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} side="bottom">
        <DrawerTrigger {...trigger} />
        <DrawerBackdrop className="topic-scrim" />
        <DrawerContent className="topic-popup topic-sheet">
          <div className="topic-grabber" />
          <DrawerTitle className="topic-title">{title}</DrawerTitle>
          {children}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange} modal>
      <PopoverTrigger {...trigger} />
      <PopoverContent
        className="topic-popup topic-popover"
        align={align}
        side="bottom"
        sideOffset={8}
      >
        <PopoverArrow className="topic-pointer" />
        <PopoverTitle className="topic-title">{title}</PopoverTitle>
        {children}
      </PopoverContent>
    </Popover>
  );
}
