// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
} from '@dnd-kit/sortable';

/**
 * What a screen reader hears of a drag. The first `onDragOver` comes at once, for the widget over
 * its own place: it says nothing, or it would replace "Picked up" before anybody hears it.
 */
export function dragAnnouncements(
  t: TFunction,
  name: (id: UniqueIdentifier) => string,
  moved: { current: boolean },
): Announcements {
  return {
    onDragStart: ({ active }) => {
      moved.current = false;
      return t('dashboard.dnd.pickedUp', { name: name(active.id) });
    },
    onDragOver: ({ active, over }) => {
      if (over == null || (!moved.current && over.id === active.id)) return undefined;
      moved.current = true;
      return t('dashboard.dnd.movedOver', { name: name(active.id), over: name(over.id) });
    },
    onDragEnd: ({ active, over }) =>
      over != null
        ? t('dashboard.dnd.dropped', { name: name(active.id), over: name(over.id) })
        : t('dashboard.dnd.cancelled', { name: name(active.id) }),
    onDragCancel: ({ active }) => t('dashboard.dnd.cancelled', { name: name(active.id) }),
  };
}

/**
 * A zone of dashboard widgets the user reorders by drag and drop: with a
 * pointer by the drag handle, or with the keyboard (Space picks up, the arrow
 * keys move, Space drops, Escape cancels), announced in the UI language.
 * Outside edit mode sorting is off; the element tree stays the same, so
 * turning edit mode on or off never remounts a widget (the 3D site layout
 * would rebuild its scene).
 */
export function SortableZone({
  ids,
  names,
  editing,
  onMove,
  children,
}: {
  /** The ids of the widgets shown, in display order. */
  ids: string[];
  /** The display name of each widget, for the screen reader announcements. */
  names: Record<string, string>;
  editing: boolean;
  /** The widget `activeId` was dropped onto the place of `overId`. */
  onMove: (activeId: string, overId: string) => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const sensors = useSensors(
    // A short move starts a drag, so a click on the handle is not one.
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const name = (id: UniqueIdentifier): string => names[String(id)] ?? String(id);
  const moved = useRef(false);
  const announcements = dragAnnouncements(t, name, moved);

  function onDragEnd(event: DragEndEvent): void {
    const { active, over } = event;
    if (over != null && active.id !== over.id) onMove(String(active.id), String(over.id));
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: t('dashboard.dnd.instructions') },
      }}
    >
      <SortableContext items={ids} strategy={rectSortingStrategy} disabled={!editing}>
        {children}
      </SortableContext>
    </DndContext>
  );
}
