// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface RemoveButtonProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /**
   * `destructive` (default) for the one removal of an area (Delete Account);
   * `outline` with a red icon for a compact action on a card (a saved credit card).
   * Both open a confirmation first.
   */
  variant?: 'destructive' | 'outline';
  size?: 'default' | 'sm';
  'aria-describedby'?: string | undefined;
  /** Layout classes only (width, grow), never size or colors. */
  className?: string;
}

/** Removes or deletes a record behind a confirmation: trash icon. The CSMS holds its own copy. */
export function RemoveButton({
  label,
  onClick,
  disabled,
  variant = 'destructive',
  size,
  'aria-describedby': describedBy,
  className,
}: RemoveButtonProps): React.JSX.Element {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className={cn('gap-2', className)}
      onClick={onClick}
      disabled={disabled}
      aria-describedby={describedBy}
    >
      <Trash2
        className={cn('h-4 w-4', variant === 'outline' && 'text-destructive')}
        aria-hidden="true"
      />
      {label}
    </Button>
  );
}
