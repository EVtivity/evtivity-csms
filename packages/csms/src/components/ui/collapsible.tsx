// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId, useState } from 'react';
import { DisclosureButton } from '@/components/ui/disclosure-button';
import { cn } from '@/lib/utils';

interface CollapsibleProps {
  /** The trigger label. */
  title: React.ReactNode;
  /**
   * `row` (default): a full-width outline row with the chevron first.
   * `row-sm`: a compact ghost row (`text-xs`) with an optional `icon` first and
   * the chevron last, for a disclosure inside a small box (AI tool steps).
   */
  size?: 'row' | 'row-sm';
  /** Icon before the title in the `row-sm` form. */
  icon?: React.ReactNode;
  contentClassName?: string;
  /** Short text after the title; wraps under it when the row is too narrow, never truncated. */
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  /** Controlled open state: the parent owns it and updates it from `onOpenChange`. */
  open?: boolean;
  /** Called when the user opens or closes it (for lazy loading the content). */
  onOpenChange?: (open: boolean) => void;
  className?: string;
  'data-testid'?: string;
  children: React.ReactNode;
}

/**
 * A disclosure: a full-width trigger row (chevron, title, short summary)
 * that shows or hides its content in place. The trigger is a real button
 * with `aria-expanded` and `aria-controls`, so Enter and Space toggle it.
 * The content renders only while open, so it can load lazily.
 */
export function Collapsible({
  title,
  size = 'row',
  icon,
  contentClassName,
  summary,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
  'data-testid': testId,
  children,
}: CollapsibleProps): React.JSX.Element {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = controlledOpen ?? ownOpen;
  const contentId = useId();
  const toggle = (next: boolean): void => {
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  return (
    <div className={cn('min-w-0', className)} data-testid={testId}>
      {size === 'row-sm' ? (
        <DisclosureButton
          open={open}
          onOpenChange={toggle}
          controls={contentId}
          chevron="end"
          chevronClassName="text-muted-foreground"
        >
          {icon}
          <span className="flex-1 text-muted-foreground">{title}</span>
        </DisclosureButton>
      ) : (
        <DisclosureButton
          open={open}
          onOpenChange={toggle}
          controls={contentId}
          variant="outline"
          size="row"
          className="items-start"
          chevronClassName="mt-0.5"
        >
          {/* The summary sits beside the title while it fits and wraps under it
              otherwise (375 px phones), never cut off. The chevron stays on the
              first line (items-start). */}
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span>{title}</span>
            {summary != null && (
              <span className="min-w-0 break-words text-muted-foreground" data-collapsible-summary>
                {summary}
              </span>
            )}
          </span>
        </DisclosureButton>
      )}
      {open && (
        <div id={contentId} className={cn('min-w-0', size === 'row' && 'pt-2', contentClassName)}>
          {children}
        </div>
      )}
    </div>
  );
}
