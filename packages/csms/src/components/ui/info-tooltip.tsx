// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Info } from 'lucide-react';
import { Tooltip } from '@/components/ui/tooltip';

/**
 * The info icon of a chart or dashboard widget title, on the shared `Tooltip`.
 * It is hidden below `lg` (no hover on touch screens) unless `showOnMobile`.
 * Field, column and value help uses `HelpTip`, which takes keyboard focus.
 */
export function InfoTooltip({
  content,
  children,
  showOnMobile = false,
}: {
  content: React.ReactNode;
  children?: React.ReactNode;
  /** When true, render the wrapper on every viewport. Used by elements that
   * have standalone value beyond the tooltip (e.g. day-over-day trend arrows)
   * where hiding them on mobile loses the indicator entirely. Default false
   * keeps the info-icon usage hidden on touch viewports where hover is
   * inaccessible. */
  showOnMobile?: boolean;
}): React.JSX.Element {
  return (
    <Tooltip
      content={content}
      triggerClassName={showOnMobile ? 'cursor-help' : 'hidden cursor-help lg:inline-flex'}
    >
      {children ?? <Info className="h-3.5 w-3.5 text-muted-foreground" />}
    </Tooltip>
  );
}
