// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const SIZE = { default: 'icon', sm: 'icon-sm', xs: 'icon-xs', touch: 'icon-touch' } as const;
const ICON_SIZE = {
  default: 'h-4 w-4',
  sm: 'h-4 w-4',
  xs: 'h-3.5 w-3.5',
  touch: 'h-4 w-4',
} as const;

/** The props every named icon button (`RemoveIconButton`, ...) takes. */
export interface NamedIconButtonProps {
  /** The accessible name and the tooltip text. */
  title: string;
  /**
   * What the button acts on, in a list where each row has the same button ("Clear Monitor:
   * OfflineThreshold"): part of the accessible name, not of the tooltip.
   */
  subject?: string | undefined;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  disabled?: boolean | undefined;
  /**
   * `default` (40 px) beside other controls; `sm` (32 px) and `xs` (24 px) only in
   * dense chrome such as a popup or panel header and a list row of small text;
   * `touch` (40 px, 44 px on a coarse pointer) on the layout designer's canvas bars.
   */
  size?: 'default' | 'sm' | 'xs' | 'touch';
  /** Set for a button that toggles a view on and off (`aria-pressed`). */
  pressed?: boolean | undefined;
  /** Layout classes only (margin, position), never colors or size. */
  className?: string | undefined;
  testId?: string | undefined;
  ref?: React.Ref<HTMLButtonElement> | undefined;
}

export interface IconActionButtonProps extends Omit<NamedIconButtonProps, 'onClick'> {
  icon: LucideIcon;
  onClick?: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined;
  /** Opens this URL in a new tab instead of calling `onClick`. */
  href?: string | undefined;
  /** While pending the icon spins (refresh) or pulses (plug in, stop) and the button is disabled. */
  pending?: 'spin' | 'pulse' | false | undefined;
  /** `destructive` tints the icon red (Stop). */
  tone?: 'default' | 'destructive';
}

/**
 * The one icon-only action button: a ghost `Button`
 * with a Lucide icon, named by `title`, which also shows in the shared `Tooltip`
 * on hover and keyboard focus. The named icon buttons (`RemoveIconButton`,
 * `EditIconButton`, ...) wrap it with their icon.
 */
export function IconActionButton({
  icon: Icon,
  title,
  subject,
  onClick,
  href,
  type = 'button',
  disabled,
  size = 'default',
  pressed,
  pending,
  tone = 'default',
  className,
  testId,
  ref,
}: IconActionButtonProps): React.JSX.Element {
  const isPending = pending === 'spin' || pending === 'pulse';
  return (
    <Tooltip content={title} triggerClassName={className}>
      <Button
        ref={ref}
        type={type}
        variant="ghost"
        size={SIZE[size]}
        className={tone === 'destructive' ? 'text-destructive hover:bg-destructive/10' : undefined}
        onClick={
          href != null
            ? () => {
                window.open(href, '_blank', 'noopener,noreferrer');
              }
            : onClick
        }
        disabled={disabled === true || isPending}
        aria-label={subject != null ? `${title}: ${subject}` : title}
        aria-pressed={pressed}
        data-testid={testId}
      >
        <Icon
          className={cn(
            ICON_SIZE[size],
            pending === 'spin' && 'animate-spin',
            pending === 'pulse' && 'animate-pulse',
          )}
          aria-hidden="true"
        />
      </Button>
    </Tooltip>
  );
}
