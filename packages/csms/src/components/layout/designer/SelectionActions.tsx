// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The buttons over a selection: duplicate it beside itself, turn it 90
// degrees, mirror it left to right, delete it. Each is one undo step.

import { useTranslation } from 'react-i18next';
import {
  Copy,
  FlipHorizontal2,
  Group,
  Lock,
  LockOpen,
  RotateCw,
  Trash2,
  Ungroup,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { ManagedTabLink } from './ManagedTabLink';
import type { Rect } from './label-places';
import { barPlace } from './stage-place';
import { freeBoxRound } from './use-free-area';
import type { Refusal, Refusals } from './use-canvas-editing';
import { SurfaceLookMenu } from './SurfaceLookMenu';
import type { Appearance } from '@evtivity/lib/site-layout-design';

type ActionKey =
  | 'group'
  | 'ungroup'
  | 'lock'
  | 'unlock'
  | 'duplicate'
  | 'turn'
  | 'mirror'
  | 'delete';

export function SelectionActions({
  box,
  taken,
  count,
  warning,
  grouped,
  pinned,
  onGroup,
  onUngroup,
  onPin,
  onDuplicate,
  onTurn,
  onMirror,
  onDelete,
  look,
  refusals,
  siteId,
}: {
  /** What the selection draws, in px of the stage. */
  box: Rect;
  /** Its handles and labels: the bar never covers them. */
  taken: readonly Rect[];
  count: number;
  /** A problem with where the selection stands (an overlap), shown before the buttons. */
  warning: string | null;
  grouped: boolean;
  pinned: boolean;
  onGroup: () => void;
  onUngroup: () => void;
  onPin: (on: boolean) => void;
  onDuplicate: () => void;
  onTurn: () => void;
  onMirror: () => void;
  onDelete: () => void;
  /** Why Turn, Mirror, Duplicate and Delete are off for this selection. */
  refusals: Refusals;
  siteId: string;
  look?:
    | { value: Appearance | undefined; onChange: (look: Appearance | undefined) => void }
    | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  // Placed by its own size, measured, in what the panels leave free. Every render: the
  // selection moves on the screen with the camera.
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: box.left, top: box.top });
  useLayoutEffect(() => {
    const el = ref.current;
    const stage = el?.offsetParent?.getBoundingClientRect();
    const free = el == null ? null : freeBoxRound(el);
    if (el == null || stage == null || free == null) return;
    const next = barPlace({
      box,
      taken,
      free: {
        left: free.left - stage.left,
        right: free.right - stage.left,
        top: free.top - stage.top,
        bottom: free.bottom - stage.top,
      },
      size: { width: el.offsetWidth, height: el.offsetHeight },
    });
    setPlace((was) => (was.left === next.left && was.top === next.top ? was : next));
  });
  const action = (
    key: ActionKey,
    icon: LucideIcon,
    run: () => void,
    refused: Refusal | null = null,
  ) => ({ key, icon, run, refused });
  const actions = [
    ...(count > 1 && !grouped ? [action('group', Group, onGroup)] : []),
    ...(grouped ? [action('ungroup', Ungroup, onUngroup)] : []),
    pinned
      ? action('unlock', LockOpen, () => {
          onPin(false);
        })
      : action('lock', Lock, () => {
          onPin(true);
        }),
    action('duplicate', Copy, onDuplicate, refusals.copy),
    action('turn', RotateCw, onTurn, refusals.turn),
    action('mirror', FlipHorizontal2, onMirror, refusals.turn),
    action('delete', Trash2, onDelete, refusals.remove),
  ];
  return (
    <div
      data-designer-ui
      data-selection-bar
      role="toolbar"
      aria-label={t('layoutDesigner.selection.label', { count })}
      ref={ref}
      // A phone narrower than the bar wraps it (the warning on its own line) inside the stage.
      // With its menu open it lies over the view cube and the notes.
      className="pointer-events-auto absolute flex w-max max-w-[calc(100%-1rem)] flex-wrap items-center justify-center gap-0.5 rounded-lg border bg-card/95 p-0.5 shadow-md has-data-designer-menu:z-10"
      style={place}
    >
      {warning != null && (
        <span
          role="status"
          className="rounded-md bg-destructive px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-destructive-foreground"
        >
          {warning}
        </span>
      )}
      {count > 1 && (
        <span className="px-1.5 text-xs text-muted-foreground tabular-nums">
          {t('layoutDesigner.selection.count', { count })}
        </span>
      )}
      {look != null && <SurfaceLookMenu item={box} value={look.value} onChange={look.onChange} />}
      {actions.map(({ key, icon: Icon, run, refused }) => {
        const label = t(`layoutDesigner.selection.${key}`);
        return (
          <DisabledWithReason
            key={key}
            active={refused != null}
            reason={refused == null ? '' : t(`layoutDesigner.notice.${refused}`)}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-touch"
              aria-label={label}
              title={refused == null ? label : undefined}
              disabled={refused != null}
              onClick={run}
            >
              <Icon className="h-4 w-4" />
            </Button>
          </DisabledWithReason>
        );
      })}
      {refusals.remove === 'managedStations' && <ManagedTabLink siteId={siteId} tab="stations" />}
      {refusals.remove === 'managedPower' && (
        <ManagedTabLink siteId={siteId} tab="load-management" />
      )}
    </div>
  );
}
