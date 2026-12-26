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
import { cn } from '@/lib/utils';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { ManagedTabLink } from './ManagedTabLink';
import type { Refusal } from './use-canvas-editing';
import { SurfaceLookMenu } from './SurfaceLookMenu';
import type { Appearance } from '@evtivity/lib/site-layout-design';

/** The least space between the bar and the stage's sides, in px. */
const EDGE_PX = 8;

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
  at,
  below = false,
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
  at: { x: number; y: number };
  /** The bar hangs under `at` (no room above the selection) instead of standing on it. */
  below?: boolean;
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
  /** Why Duplicate and Delete are off for this selection. */
  refusals: { copy: Refusal | null; remove: Refusal | null };
  siteId: string;
  look?:
    | { value: Appearance | undefined; onChange: (look: Appearance | undefined) => void }
    | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  // Kept inside the stage: the bar's own width, measured, against the stage's.
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(at.x);
  useLayoutEffect(() => {
    const el = ref.current;
    const stage = el?.offsetParent;
    if (el == null || !(stage instanceof HTMLElement)) return;
    const half = el.offsetWidth / 2;
    const max = stage.clientWidth - half - EDGE_PX;
    setLeft(Math.max(half + EDGE_PX, Math.min(max, at.x)));
  }, [at.x, at.y]);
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
    action('turn', RotateCw, onTurn),
    action('mirror', FlipHorizontal2, onMirror),
    action('delete', Trash2, onDelete, refusals.remove),
  ];
  return (
    <div
      data-designer-ui
      role="toolbar"
      aria-label={t('layoutDesigner.selection.label', { count })}
      ref={ref}
      className={cn(
        // A phone narrower than the bar wraps it (the warning on its own line) inside the stage.
        'pointer-events-auto absolute flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-0.5 rounded-lg border bg-card/95 p-0.5 shadow-md',
        !below && '-translate-y-full',
      )}
      style={{ left, top: at.y }}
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
      {look != null && <SurfaceLookMenu value={look.value} onChange={look.onChange} />}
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
