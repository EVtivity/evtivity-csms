// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { EyeOff, GripVertical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MoveUpIconButton } from '@/components/move-up-icon-button';
import { MoveDownIconButton } from '@/components/move-down-icon-button';
import { cn } from '@/lib/utils';

interface SortableWidgetProps {
  id: string;
  name: string;
  editing: boolean;
  onHide: (id: string) => void;
  /** Moves the widget one place up; left out for the first widget. */
  onMoveUp?: (() => void) | undefined;
  /** Moves the widget one place down; left out for the last widget. */
  onMoveDown?: (() => void) | undefined;
  className?: string | undefined;
  children: React.ReactNode;
}

/**
 * One dashboard widget in a `SortableZone`. In edit mode it carries a drag
 * handle from md up (the only place a pointer drag starts) and, below md,
 * Move Up and Move Down buttons instead (one column on phones, where a long
 * drag fights the page scroll), and a hide button. They stand in a row above the widget, so
 * they never cover a control of it. The element tree is the same in and out of edit
 * mode, so switching it never remounts the widget. A widget that renders
 * nothing takes no grid cell (`empty:hidden`).
 */
export function SortableWidget({
  id,
  name,
  editing,
  onHide,
  onMoveUp,
  onMoveDown,
  className,
  children,
}: SortableWidgetProps): React.JSX.Element {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled: !editing });
  const style = editing
    ? {
        transform: CSS.Translate.toString(transform),
        transition,
      }
    : undefined;
  return (
    <div
      ref={setNodeRef}
      style={style}
      data-widget={id}
      className={cn(
        'min-w-0',
        editing
          ? 'relative flex flex-col rounded-lg outline-dashed outline-2 outline-offset-2 outline-border'
          : 'empty:hidden',
        editing && isDragging && 'z-10 opacity-70',
        className,
      )}
    >
      {editing ? (
        <div className="mb-1 flex shrink-0 gap-1 self-end rounded-md border border-border bg-background/95 p-0.5 shadow-xs">
          <Button
            ref={setActivatorNodeRef}
            type="button"
            variant="ghost"
            size="icon-xs"
            className="hidden cursor-grab touch-none md:inline-flex"
            aria-label={t('dashboard.moveWidget', { name })}
            {...attributes}
            {...listeners}
          >
            <GripVertical className="h-4 w-4" />
          </Button>
          <MoveUpIconButton
            size="xs"
            className="md:hidden"
            title={t('dashboard.moveWidgetUp', { name })}
            disabled={onMoveUp == null}
            onClick={() => {
              onMoveUp?.();
            }}
          />
          <MoveDownIconButton
            size="xs"
            className="md:hidden"
            title={t('dashboard.moveWidgetDown', { name })}
            disabled={onMoveDown == null}
            onClick={() => {
              onMoveDown?.();
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('dashboard.hideWidget', { name })}
            onClick={() => {
              onHide(id);
            }}
          >
            <EyeOff className="h-4 w-4" />
          </Button>
        </div>
      ) : null}
      {children}
    </div>
  );
}
