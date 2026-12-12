// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';

/** A label and value list: one row per item, the label on the left and the value on the right. */
export function DescriptionList({
  className,
  ...props
}: React.HTMLAttributes<HTMLDListElement>): React.JSX.Element {
  return <dl className={cn('space-y-3 text-sm', className)} {...props} />;
}

export function DescriptionItem({
  label,
  children,
  className,
  valueClassName,
  valueTestId,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  valueClassName?: string;
  valueTestId?: string;
}): React.JSX.Element {
  return (
    <div className={cn('flex justify-between gap-4', className)}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        className={cn('min-w-0 text-right font-medium wrap-anywhere', valueClassName)}
        data-testid={valueTestId}
      >
        {children}
      </dd>
    </div>
  );
}
