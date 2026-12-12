// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui/spinner';

interface ProgressLineProps {
  /** What is in progress ("Waiting for the station", "Uploading 2 of 5"). */
  children: React.ReactNode;
  /** `inline` sits inside a line of text (a description); `block` is its own row. */
  as?: 'block' | 'inline';
  className?: string | undefined;
  testId?: string | undefined;
}

/**
 * An action in progress: the small brand spinner and a muted line, announced
 * as a status. Loading of data uses `LoadingState` instead.
 */
export function ProgressLine({
  children,
  as = 'block',
  className,
  testId,
}: ProgressLineProps): React.JSX.Element {
  const Tag = as === 'inline' ? 'span' : 'div';
  return (
    <Tag
      role="status"
      data-testid={testId}
      className={cn(
        as === 'inline' ? 'inline-flex' : 'flex',
        'items-center gap-2 text-sm text-muted-foreground',
        className,
      )}
    >
      <Spinner />
      <span>{children}</span>
    </Tag>
  );
}
