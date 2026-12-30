// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface CollapsibleCardProps {
  title: string;
  /** Muted text under the title, inside the header. */
  description?: React.ReactNode;
  /** Short status beside the title (badges, counts); wraps under it when narrow. */
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  /** Controlled open state: the parent owns it and updates it from `onOpenChange`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  contentClassName?: string;
  'data-testid'?: string;
  children: React.ReactNode;
}

/**
 * A card whose own header opens and closes it: the title, description and
 * summary sit in the card header like any card, and the whole header is one
 * button (`aria-expanded`, `aria-controls`, Enter and Space) with a chevron on
 * the right. The body renders only while open, so it can load lazily.
 */
export function CollapsibleCard({
  title,
  description,
  summary,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
  contentClassName,
  'data-testid': testId,
  children,
}: CollapsibleCardProps): React.JSX.Element {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = controlledOpen ?? ownOpen;
  const contentId = useId();
  return (
    <Card className={className} data-testid={testId}>
      <CardHeader className="p-0">
        <CardTitle>
          <button
            type="button"
            data-keeps-values=""
            aria-expanded={open}
            aria-controls={contentId}
            className={cn(
              'flex w-full items-start gap-3 p-6 text-left transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 motion-reduce:transition-none',
              open ? 'rounded-t-lg' : 'rounded-lg',
            )}
            onClick={() => {
              const next = !open;
              setOwnOpen(next);
              onOpenChange?.(next);
            }}
          >
            <span className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{title}</span>
                {summary != null && (
                  <span className="text-sm font-normal tracking-normal" data-collapsible-summary>
                    {summary}
                  </span>
                )}
              </span>
              {description != null && (
                <span className="text-sm font-normal leading-normal tracking-normal text-muted-foreground">
                  {description}
                </span>
              )}
            </span>
            <ChevronDown
              className={cn(
                'mt-1 h-5 w-5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                open && 'rotate-180',
              )}
              aria-hidden="true"
            />
          </button>
        </CardTitle>
      </CardHeader>
      {open && (
        <CardContent id={contentId} className={contentClassName}>
          {children}
        </CardContent>
      )}
    </Card>
  );
}
