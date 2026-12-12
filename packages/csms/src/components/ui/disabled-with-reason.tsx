// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId } from 'react';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * A disabled control with the reason it is disabled: a tooltip on hover and
 * focus, and the same reason for screen readers. A disabled button takes no
 * focus, so the wrapper is focusable and carries the reason to keyboard users.
 */
export function DisabledWithReason({
  reason,
  testId,
  className,
  active = true,
  children,
}: {
  reason: string;
  testId?: string;
  /** Layout classes for the wrapper (width in a grid cell), never colors or size. */
  className?: string | undefined;
  /** False renders the control alone, while it is not disabled for this reason. */
  active?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const reasonId = useId();
  if (!active) return <>{children}</>;
  return (
    <Tooltip content={reason} triggerClassName={className}>
      <span
        tabIndex={0}
        aria-describedby={reasonId}
        className={cn(
          'inline-flex rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          className,
        )}
        data-testid={testId}
      >
        {children}
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      </span>
    </Tooltip>
  );
}
