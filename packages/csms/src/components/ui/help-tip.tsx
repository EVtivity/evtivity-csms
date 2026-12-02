// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { HelpCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tooltip } from './tooltip';

/**
 * A label with its help: the label text, then a help icon. The tooltip opens
 * while the label or the icon is hovered, or the icon has keyboard focus.
 * Without `children` it is the icon alone (beside a label rendered elsewhere).
 */
export function HelpTip({
  content,
  label,
  children,
  side = 'top',
  className,
  testId,
}: {
  content: React.ReactNode;
  /** The accessible name of the icon. */
  label: string;
  /** The label text shown before the icon. */
  children?: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string | undefined;
  testId?: string | undefined;
}): React.JSX.Element {
  return (
    <Tooltip content={content} side={side}>
      <span className={cn('inline-flex items-center gap-1', className)}>
        {children}
        <span
          tabIndex={0}
          role="img"
          aria-label={label}
          data-testid={testId}
          className="inline-flex cursor-help rounded-sm text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </span>
    </Tooltip>
  );
}
