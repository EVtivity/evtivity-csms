// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface DisclosureButtonProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-expanded' | 'aria-controls' | 'onClick' | 'type'
> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The id of the region it shows and hides. */
  controls?: string;
  /** A plus that turns into a minus while open, after the label. */
  indicatorClassName?: string;
}

/**
 * The portal disclosure trigger: a real button with `aria-expanded` and
 * `aria-controls` around content the caller lays out (the price line), with a
 * plus or minus after it.
 */
export function DisclosureButton({
  open,
  onOpenChange,
  controls,
  indicatorClassName,
  className,
  children,
  ...props
}: DisclosureButtonProps): React.JSX.Element {
  const Indicator = open ? Minus : Plus;
  return (
    <button
      {...props}
      type="button"
      className={cn(
        'w-full rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
        className,
      )}
      aria-expanded={open}
      aria-controls={controls}
      onClick={() => {
        onOpenChange(!open);
      }}
    >
      {children}
      <Indicator
        className={cn('h-4 w-4 shrink-0 text-muted-foreground', indicatorClassName)}
        aria-hidden="true"
      />
    </button>
  );
}
