// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';

/** One style per meaning (owner decision 2026-12-12). */
const TONE = {
  /** A plain count (active filters, watched chargers). */
  count: 'bg-primary text-primary-foreground',
  /** Items waiting on the user (actions to decide, unassigned cases). */
  attention: 'bg-warning text-warning-foreground',
  /** Unread messages or notifications. */
  unread: 'bg-destructive text-destructive-foreground',
} as const;

interface CountBadgeProps {
  count: number;
  tone: keyof typeof TONE;
  /** `corner` sits over the top right of an icon (its parent is `relative`); `inline` follows a label. */
  placement?: 'corner' | 'inline';
  /** Shows `99+` above this number. */
  max?: number;
  /** The screen reader text (a pluralized "3 unread notifications"). */
  label?: string | undefined;
  /** Hidden from screen readers when the control beside it already says the count. */
  decorative?: boolean;
  className?: string | undefined;
  testId?: string | undefined;
}

/** A small count pill; renders nothing at 0. */
export function CountBadge({
  count,
  tone,
  placement = 'inline',
  max = 99,
  label,
  decorative = false,
  className,
  testId,
}: CountBadgeProps): React.JSX.Element | null {
  if (count <= 0) return null;
  return (
    <span
      role={label != null ? 'status' : undefined}
      aria-label={label}
      aria-hidden={decorative ? true : undefined}
      data-testid={testId}
      className={cn(
        'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums',
        TONE[tone],
        placement === 'corner' && 'absolute -right-1 -top-1',
        className,
      )}
    >
      {count > max ? `${String(max)}+` : String(count)}
    </span>
  );
}
