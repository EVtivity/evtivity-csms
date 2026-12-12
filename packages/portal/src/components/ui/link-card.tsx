// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { Link } from 'react-router';
import type { LinkProps } from 'react-router';
import { cn } from '@/lib/utils';
import { CARD_CLASS } from '@/components/ui/card';

/** `tint`: the card takes the accent color on hover. `shadow`: the card lifts on hover. */
export type LinkCardHover = 'tint' | 'shadow';

const HOVER: Record<LinkCardHover, string> = {
  tint: 'transition-colors hover:bg-accent/50',
  shadow: 'transition-shadow hover:shadow-md',
};

const FOCUS = 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';

export interface LinkCardProps extends LinkProps {
  hover?: LinkCardHover | undefined;
  /**
   * A control of its own beside the link content (a remove button). The whole card
   * still opens the link; the control sits above it and keeps its own click.
   */
  action?: React.ReactNode;
  /** `side` (default): the control on the right of the content. `below`: under it. */
  actionPlacement?: 'side' | 'below' | undefined;
  /** Spacing classes for the control's container (`px-3 pb-3`). */
  actionClassName?: string | undefined;
}

/**
 * A card that opens a page: the card is a link, so it takes a tab stop, opens
 * with Enter and shows the focus ring. Never a `Card` with `onClick`.
 */
export function LinkCard({
  hover = 'tint',
  action,
  actionPlacement = 'side',
  actionClassName,
  className,
  children,
  ...props
}: LinkCardProps): React.JSX.Element {
  if (action == null || action === false) {
    return (
      <Link className={cn(CARD_CLASS, 'block', HOVER[hover], FOCUS, className)} {...props}>
        {children}
      </Link>
    );
  }
  return (
    <div
      className={cn(
        CARD_CLASS,
        'relative',
        actionPlacement === 'side' && 'flex items-center gap-3',
        HOVER[hover],
        'has-[>a:focus-visible]:ring-2 has-[>a:focus-visible]:ring-ring',
        className,
      )}
    >
      <Link
        className={cn(
          'block outline-hidden after:absolute after:inset-0 after:rounded-lg',
          actionPlacement === 'side' && 'min-w-0 flex-1',
        )}
        {...props}
      >
        {children}
      </Link>
      <div className={cn('relative', actionPlacement === 'side' && 'shrink-0', actionClassName)}>
        {action}
      </div>
    </div>
  );
}
