// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One icon button of the designer's bars, its name as the tooltip and the
// accessible name; the snap and layer icons the bars and the Browser share.

import { createContext, useContext } from 'react';
import {
  AlignCenterVertical,
  Building2,
  CircleOff,
  Grid3x3,
  Lamp,
  Route,
  Signpost,
  Square,
  SquareParking,
  Tag,
  TreeDeciduous,
  TriangleRight,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { SnapMode } from './snap';
import type { Layer } from '@evtivity/lib/site-layout-design';

export const SNAP_ICON: Record<SnapMode, LucideIcon> = {
  grid: Grid3x3,
  alignment: AlignCenterVertical,
  angles: TriangleRight,
  off: CircleOff,
};

export const LAYER_ICON: Record<Layer, LucideIcon> = {
  ground: Square,
  spaces: SquareParking,
  markings: Route,
  structures: Building2,
  furniture: Lamp,
  signs: Signpost,
  planting: TreeDeciduous,
  labels: Tag,
};

/** A tool that is on: a soft brand blue fill, its icon and name in the brand blue. */
export const ON_CLASS = 'bg-primary/10 text-link hover:bg-primary/15 hover:text-link';

/** True inside a toolbar that shows each tool's name under its icon. */
export const ToolCaptions = createContext(false);

interface PlainToolProps {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** The main tools of a toolbar group draw a larger icon, as in CAD toolbars. */
  large?: boolean;
  /** A shorter name shown under the icon where the full one is long (the full one stays the tooltip). */
  caption?: string;
}

/** One tool of a toolbar; off for a `reason`, it shows that reason on hover, focus and to screen readers. */
export function ToolButton({ reason, ...tool }: ToolButtonProps): React.JSX.Element {
  if (reason == null) return <PlainToolButton {...tool} />;
  return (
    <DisabledWithReason reason={reason}>
      <PlainToolButton {...tool} disabled />
    </DisabledWithReason>
  );
}

interface ToolButtonProps extends PlainToolProps {
  /** Why the tool is off now. */
  reason?: string | null | undefined;
}

function PlainToolButton({
  label,
  icon: Icon,
  onClick,
  pressed,
  disabled = false,
  side = 'bottom',
  large = false,
  caption,
}: PlainToolProps): React.JSX.Element {
  const captions = useContext(ToolCaptions);
  if (captions) {
    // The name under the icon, so no hover is needed to read it.
    return (
      <button
        type="button"
        {...(caption != null ? { 'aria-label': label, title: label } : {})}
        {...(pressed != null ? { 'aria-pressed': pressed } : {})}
        disabled={disabled}
        className={cn(
          'flex min-w-12 flex-col items-center justify-center gap-1 rounded-md px-2 py-1 text-xs pointer-coarse:min-h-11 leading-none text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50',
          pressed === true && ON_CLASS,
        )}
        onClick={onClick}
      >
        {/* One icon box for every size, so the names line up across the bar. */}
        <span className="flex h-5 items-center">
          <Icon className={large ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
        </span>
        <span className="whitespace-nowrap">{caption ?? label}</span>
      </button>
    );
  }
  return (
    <Tooltip content={label} side={side}>
      <Button
        type="button"
        variant="ghost"
        // A finger needs a 44 px target; a mouse keeps the 40 px button.
        size="icon-touch"
        aria-label={label}
        {...(pressed != null ? { 'aria-pressed': pressed } : {})}
        disabled={disabled}
        className={cn(pressed === true && ON_CLASS)}
        onClick={onClick}
      >
        <Icon className={large ? 'h-5 w-5' : 'h-4 w-4'} />
      </Button>
    </Tooltip>
  );
}
