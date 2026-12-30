// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import type { LucideIcon } from 'lucide-react';
import { IconBadge, type IconBadgeTone } from '@/components/ui/icon-badge';
import { SectionHeading } from '@/components/ui/section-heading';
import { cn } from '@/lib/utils';

interface TimelineProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

/** A list of events grouped by day: holds `TimelineGroup`s, newest first. */
export function Timeline({ children, className, ...props }: TimelineProps): React.JSX.Element {
  return (
    <div className={cn('space-y-6', className)} {...props}>
      {children}
    </div>
  );
}

interface TimelineGroupProps {
  /** The day heading (a date in the time zone of the events); left out for a group without a day. */
  heading?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}

/** The events of one day under its heading, on one vertical line. */
export function TimelineGroup({
  heading,
  children,
  testId,
}: TimelineGroupProps): React.JSX.Element {
  return (
    <section className="space-y-3" data-testid={testId}>
      {heading != null && <SectionHeading as="h4" title={heading} testId="timeline-day-heading" />}
      <ol className="space-y-0">{children}</ol>
    </section>
  );
}

interface TimelineItemProps {
  /** The time of the event, in the fixed-width left column. */
  time?: React.ReactNode;
  icon: LucideIcon;
  /** The semantic color of the icon. */
  tone: IconBadgeTone;
  /** One line naming the event. */
  title: React.ReactNode;
  /** Status badges beside the title (each with text, never color alone). */
  badges?: React.ReactNode;
  /** The muted detail line under the title. */
  detail?: React.ReactNode;
  /** More lines under the detail, such as a hint. */
  children?: React.ReactNode;
  /** The event goes on now: its icon turns. */
  busy?: boolean;
  /** A control on the right of the row (on its own line on phones). */
  action?: React.ReactNode;
  testId?: string;
}

/**
 * One event of a `TimelineGroup`: the time, a kind icon on the vertical line,
 * the title with its badges, a muted detail line and an optional action.
 */
export function TimelineItem({
  time,
  icon,
  tone,
  title,
  badges,
  detail,
  children,
  busy = false,
  action,
  testId,
}: TimelineItemProps): React.JSX.Element {
  return (
    <li className="group/timeline-item flex gap-3" data-testid={testId ?? 'timeline-item'}>
      <span
        className="w-20 shrink-0 pt-1 text-xs text-muted-foreground tabular-nums"
        data-testid="timeline-item-time"
      >
        {time}
      </span>
      <span className="flex shrink-0 flex-col items-center" aria-hidden="true">
        <IconBadge
          icon={icon}
          tone={tone}
          size="sm"
          className={cn(
            'rounded-full',
            busy && '[&>svg]:animate-spin motion-reduce:[&>svg]:animate-none',
          )}
        />
        <span className="w-px flex-1 bg-border group-last/timeline-item:hidden" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2 pb-5 group-last/timeline-item:pb-0 sm:flex-row sm:items-start sm:justify-between">
        <span className="flex min-w-0 flex-col gap-1 pt-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{title}</span>
            {badges}
          </span>
          {detail != null && (
            <span className="wrap-anywhere text-xs text-muted-foreground">{detail}</span>
          )}
          {children}
        </span>
        {action != null && <span className="shrink-0">{action}</span>}
      </span>
    </li>
  );
}
