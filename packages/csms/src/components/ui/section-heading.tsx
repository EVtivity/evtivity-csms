// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';

interface SectionHeadingProps {
  /** The heading level; `h3` under a card or tab title. */
  as?: 'h2' | 'h3' | 'h4';
  title: React.ReactNode;
  /** One help line under the title. */
  description?: React.ReactNode;
  /** Controls on the right of the title. */
  actions?: React.ReactNode;
  /** Classes of the heading alone, or of the wrapper with a description or actions. */
  className?: string | undefined;
  testId?: string | undefined;
}

/**
 * A sub-section heading inside a card, tab or dialog (owner decision 11 of the UI
 * consolidation: `text-sm font-semibold`). Without a description or actions it renders
 * the heading element alone, so it fits inline rows.
 */
export function SectionHeading({
  as: Tag = 'h3',
  title,
  description,
  actions,
  className,
  testId,
}: SectionHeadingProps): React.JSX.Element {
  const heading = <Tag className="text-sm font-semibold">{title}</Tag>;
  if (description == null && actions == null) {
    return (
      <Tag className={cn('text-sm font-semibold', className)} data-testid={testId}>
        {title}
      </Tag>
    );
  }
  const text =
    description == null ? (
      heading
    ) : (
      <div className="min-w-0 space-y-1">
        {heading}
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
    );
  if (actions == null) {
    return (
      <div className={className} data-testid={testId}>
        {text}
      </div>
    );
  }
  return (
    <div
      className={cn('flex flex-wrap items-center justify-between gap-2', className)}
      data-testid={testId}
    >
      {text}
      {actions}
    </div>
  );
}
