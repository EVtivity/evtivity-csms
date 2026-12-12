// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Progress } from '@/components/ui/progress';

interface UsageBarProps {
  /** Share of the budget used, in percent; null when there is no limit. */
  percent: number | null;
  /** The warning level in percent (`ai.budget.warnPercent`); omitted: warn only when used up. */
  warnPercent?: number | undefined;
  label: string;
  className?: string;
}

/** A budget bar: primary below the warning level, warning above it, destructive when used up. */
export function UsageBar({
  percent,
  warnPercent,
  label,
  className,
}: UsageBarProps): React.JSX.Element | null {
  if (percent == null) return null;
  const variant =
    percent >= 100
      ? 'destructive'
      : warnPercent != null && percent >= warnPercent
        ? 'warning'
        : 'default';
  return <Progress value={percent} variant={variant} aria-label={label} className={className} />;
}
