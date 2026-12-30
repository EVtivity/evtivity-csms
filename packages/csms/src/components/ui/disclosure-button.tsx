// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface DisclosureButtonProps extends Omit<
  ButtonProps,
  'aria-expanded' | 'aria-controls' | 'onClick' | 'type'
> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The id of the region it shows and hides. */
  controls?: string;
  /**
   * `start`: a right chevron before the label that turns down when open.
   * `end`: a down chevron after the label that turns up when open.
   * `none`: the row itself is the cue (a log line that opens its detail).
   */
  chevron?: 'start' | 'end' | 'none';
  chevronClassName?: string;
}

/**
 * The one disclosure trigger: a real button with `aria-expanded` and
 * `aria-controls`, so Enter and Space toggle it. `Collapsible` builds on it;
 * rows whose trigger shares a line with other content use it directly.
 */
export function DisclosureButton({
  open,
  onOpenChange,
  controls,
  chevron = 'start',
  chevronClassName,
  variant = 'ghost',
  size = 'row-sm',
  children,
  ...props
}: DisclosureButtonProps): React.JSX.Element {
  return (
    <Button
      {...props}
      type="button"
      variant={variant}
      size={size}
      data-keeps-values=""
      aria-expanded={open}
      aria-controls={controls}
      onClick={() => {
        onOpenChange(!open);
      }}
    >
      {chevron === 'start' && (
        <ChevronRight
          className={cn(
            'h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none',
            open && 'rotate-90',
            chevronClassName,
          )}
          aria-hidden="true"
        />
      )}
      {children}
      {chevron === 'end' && (
        <ChevronDown
          className={cn(
            'h-3 w-3 shrink-0 transition-transform motion-reduce:transition-none',
            open && 'rotate-180',
            chevronClassName,
          )}
          aria-hidden="true"
        />
      )}
    </Button>
  );
}
