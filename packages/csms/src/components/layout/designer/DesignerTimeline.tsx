// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The timeline at the bottom of the designer: one icon per change of this session, oldest
// first, the marker after
// the last one in effect. Click a change to roll the drawing to just after
// it; the steps past the marker stay until a new change replaces them. The
// buttons go to the start, one back, one forward and to the end.

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HelpTip } from '@/components/ui/help-tip';
import { Tooltip } from '@/components/ui/tooltip';
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  FileImage,
  Group,
  Layers,
  LayoutTemplate,
  Lock,
  Move,
  Pencil,
  Plus,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { ToolButton } from './ToolButton';
import type { StepKind, StepSummary } from './timeline-steps';

const STEP_ICON: Record<StepKind, LucideIcon> = {
  siteType: LayoutTemplate,
  floors: Layers,
  plan: FileImage,
  add: Plus,
  delete: Trash2,
  group: Group,
  lock: Lock,
  move: Move,
  edit: Pencil,
};

type TimelineKey = 'hint' | 'label' | 'start' | 'back' | 'forward' | 'end' | 'empty';

export function DesignerTimeline({
  steps,
  done,
  onTravel,
  onRemove,
  sheet = false,
}: {
  /** In the phone layout's History sheet: no card of its own, the steps wrap. */
  sheet?: boolean;
  /** Every step of the session, oldest first. */
  steps: readonly StepSummary[];
  /** How many of them are in effect (the rest were undone). */
  done: number;
  /** Rolls the drawing to `done` steps in effect. */
  onTravel: (done: number) => void;
  /** Takes the steps at these indexes out (Del or Backspace on the selected steps). */
  onRemove: (indexes: ReadonlySet<number>) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  // The highlighted steps: a click picks one, Ctrl or Cmd adds or drops one, Shift a range.
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const anchor = useRef<number | null>(null);
  // A new or shorter list (a step removed, a new change) clears the highlight.
  useEffect(() => {
    setPicked(new Set());
    anchor.current = null;
  }, [steps.length]);
  const tl = (key: TimelineKey): string => t(`layoutDesigner.timeline.${key}`);
  return (
    <div
      data-designer-ui
      role="toolbar"
      aria-label={t('layoutDesigner.timeline.label')}
      className={cn(
        'pointer-events-auto flex max-w-full items-center gap-1',
        sheet ? 'flex-wrap' : 'rounded-lg border bg-card/95 p-1 shadow-md',
      )}
      data-designer-timeline
      onKeyDown={(e) => {
        if ((e.key === 'Delete' || e.key === 'Backspace') && picked.size > 0) {
          e.preventDefault();
          e.stopPropagation();
          onRemove(picked);
        } else if (e.key === 'Escape' && picked.size > 0) {
          setPicked(new Set());
        }
      }}
    >
      <ToolButton
        side="top"
        label={tl('start')}
        icon={ChevronFirst}
        disabled={done === 0}
        onClick={() => {
          onTravel(0);
        }}
      />
      <ToolButton
        side="top"
        label={tl('back')}
        icon={ChevronLeft}
        disabled={done === 0}
        onClick={() => {
          onTravel(done - 1);
        }}
      />
      <ToolButton
        side="top"
        label={tl('forward')}
        icon={ChevronRight}
        disabled={done >= steps.length}
        onClick={() => {
          onTravel(done + 1);
        }}
      />
      <ToolButton
        side="top"
        label={tl('end')}
        icon={ChevronLast}
        disabled={done >= steps.length}
        onClick={() => {
          onTravel(steps.length);
        }}
      />
      <span className="mx-1 h-6 w-px shrink-0 bg-border" aria-hidden="true" />
      <ol
        className={cn(
          'flex min-w-0 items-center gap-0.5',
          sheet ? 'order-last w-full flex-wrap' : 'overflow-x-auto',
        )}
      >
        {steps.length === 0 && (
          <li className="px-2 text-xs text-muted-foreground">{tl('empty')}</li>
        )}
        {steps.map((s, i) => {
          const Icon = STEP_ICON[s.kind];
          const label = t(`layoutDesigner.timeline.kinds.${s.kind}`, { count: s.count });
          const inEffect = i < done;
          return (
            <li key={i} className="flex items-center">
              <Tooltip content={label} side="top">
                <button
                  type="button"
                  aria-label={t('layoutDesigner.timeline.goTo', { n: i + 1, change: label })}
                  aria-current={i === done - 1 ? 'step' : undefined}
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-sm border pointer-coarse:size-11 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden',
                    inEffect
                      ? 'border-primary/40 bg-primary/10 text-link hover:bg-primary/20'
                      : 'border-dashed text-muted-foreground opacity-60 hover:opacity-100',
                    picked.has(i) && 'ring-2 ring-primary ring-offset-1 ring-offset-card',
                  )}
                  aria-pressed={picked.has(i)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) {
                      const next = new Set(picked);
                      if (next.has(i)) next.delete(i);
                      else next.add(i);
                      setPicked(next);
                      anchor.current = i;
                      return;
                    }
                    if (e.shiftKey && anchor.current != null) {
                      const lo = Math.min(anchor.current, i);
                      const hi = Math.max(anchor.current, i);
                      setPicked(new Set(Array.from({ length: hi - lo + 1 }, (_, k) => lo + k)));
                      return;
                    }
                    setPicked(new Set([i]));
                    anchor.current = i;
                    onTravel(i + 1);
                  }}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </button>
              </Tooltip>
              {i === done - 1 && (
                <span
                  className="ml-0.5 h-7 w-1 rounded-sm bg-primary pointer-coarse:h-11"
                  aria-hidden="true"
                />
              )}
            </li>
          );
        })}
      </ol>
      <HelpTip content={tl('hint')} className="mx-1 shrink-0" />
    </div>
  );
}
