// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { CardContentVariant } from '@/components/ui/card';
import { HelpTip } from '@/components/ui/help-tip';
import { cn } from '@/lib/utils';

/**
 * `row`: the actions on the right of the title, wrapping under it when narrow.
 * `stack`: the actions under the title on phones, beside it from `sm`.
 * `below`: the actions stacked under the title at every width.
 */
export type ChartCardHeaderLayout = 'row' | 'stack' | 'below';

const HEADER_LAYOUT: Record<ChartCardHeaderLayout, string> = {
  row: 'flex flex-row flex-wrap items-center justify-between gap-2 space-y-0',
  stack:
    'flex flex-col gap-3 space-y-0 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between',
  below: 'space-y-4',
};

/**
 * A chart card fills the height of its grid cell (a stretched grid item is a
 * definite height, so `h-full` resolves; anywhere else it is auto).
 */
export const CHART_CARD_CLASS = 'flex h-full flex-col';

interface ChartCardProps {
  title: React.ReactNode;
  /** The help text behind the info icon beside the title. */
  info?: React.ReactNode;
  /** Short muted lines under the title (a chart summary). */
  description?: React.ReactNode;
  /** Controls of the card header (a date range, filters, links). */
  actions?: React.ReactNode;
  headerLayout?: ChartCardHeaderLayout;
  contentVariant?: CardContentVariant;
  contentClassName?: string | undefined;
  className?: string | undefined;
  testId?: string | undefined;
  /** Content after the body, such as a divided "View all" footer. */
  footer?: React.ReactNode;
  /** The card body, usually a `ChartBody`. */
  children: React.ReactNode;
}

/** A dashboard or metrics chart card: the title with its info icon, the actions, the body. */
export const ChartCard = React.forwardRef<HTMLDivElement, ChartCardProps>(
  (
    {
      title,
      info,
      description,
      actions,
      headerLayout = 'row',
      contentVariant,
      contentClassName,
      className,
      testId,
      footer,
      children,
    },
    ref,
  ) => {
    const heading = (
      <CardTitle className="text-base flex items-center gap-1.5">
        {title}
        {info != null && (
          <HelpTip
            content={<div className="max-w-56">{info}</div>}
            label={typeof info === 'string' ? info : undefined}
          />
        )}
      </CardTitle>
    );
    return (
      <Card ref={ref} className={cn(CHART_CARD_CLASS, className)} data-testid={testId}>
        <CardHeader className={cn(HEADER_LAYOUT[headerLayout])}>
          {description == null ? (
            heading
          ) : (
            <div className="space-y-1">
              {heading}
              {description}
            </div>
          )}
          {actions}
        </CardHeader>
        <CardContent
          {...(contentVariant != null ? { variant: contentVariant } : {})}
          // The body takes the spare height, so a footer stays at the bottom.
          className={cn('flex-1', contentClassName)}
        >
          {children}
        </CardContent>
        {footer}
      </Card>
    );
  },
);
ChartCard.displayName = 'ChartCard';
