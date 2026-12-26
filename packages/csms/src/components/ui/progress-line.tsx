// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui/spinner';

interface ProgressLineProps {
  /** What is in progress ("Waiting for the station", "Uploading 2 of 5"). */
  children: React.ReactNode;
  /** `inline` sits inside a line of text (a description); `block` is its own row. */
  as?: 'block' | 'inline';
  /** False where another element of the page announces the progress, such as one of many table rows. */
  announce?: boolean;
  className?: string | undefined;
  testId?: string | undefined;
}

/**
 * An action in progress: the small brand spinner and a muted line, announced
 * as a status unless `announce` is false. Loading of data uses `LoadingState` instead.
 */
export function ProgressLine({
  children,
  as = 'block',
  announce = true,
  className,
  testId,
}: ProgressLineProps): React.JSX.Element {
  const Tag = as === 'inline' ? 'span' : 'div';
  return (
    <Tag
      role={announce ? 'status' : undefined}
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
