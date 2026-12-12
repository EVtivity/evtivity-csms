// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** The props every named icon button (`RemoveIconButton`, ...) takes. */
export interface NamedIconButtonProps {
  /** The accessible name and the tooltip text. */
  title: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  disabled?: boolean | undefined;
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
 * The one icon-only action button (owner decision 2026-12-12): a ghost `Button`
 * with a Lucide icon, named by `title`, which also shows in the shared `Tooltip`
 * on hover and keyboard focus. The named icon buttons (`RemoveIconButton`,
 * `EditIconButton`, ...) wrap it with their icon.
 */
export function IconActionButton({
  icon: Icon,
  title,
  onClick,
  href,
  type = 'button',
  disabled,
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
        size="icon"
        className={tone === 'destructive' ? 'text-destructive hover:bg-destructive/10' : undefined}
        onClick={
          href != null
            ? () => {
                window.open(href, '_blank', 'noopener,noreferrer');
              }
            : onClick
        }
        disabled={disabled === true || isPending}
        aria-label={title}
        aria-pressed={pressed}
        data-testid={testId}
      >
        <Icon
          className={cn(
            'h-4 w-4',
            pending === 'spin' && 'animate-spin',
            pending === 'pulse' && 'animate-pulse',
          )}
          aria-hidden="true"
        />
      </Button>
    </Tooltip>
  );
}
