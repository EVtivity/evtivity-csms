// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X } from 'lucide-react';
import { useFieldDisabled } from '@/components/ui/field-lock';
import { cn } from '@/lib/utils';

interface RemovableChipProps {
  children: React.ReactNode;
  onRemove: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** The remove button's accessible name ("Remove tag Front"). */
  removeLabel: string;
  disabled?: boolean | undefined;
  className?: string;
}

/** A small muted chip with an X that removes it (an image tag, a picked file, a linked session). */
export function RemovableChip({
  children,
  onRemove,
  removeLabel,
  disabled: ownDisabled,
  className,
}: RemovableChipProps): React.JSX.Element {
  const disabled = useFieldDisabled(ownDisabled);
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-sm bg-muted px-2 py-1 text-xs',
        className,
      )}
    >
      <span className="min-w-0 break-words">{children}</span>
      <button
        type="button"
        aria-label={removeLabel}
        disabled={disabled}
        onClick={onRemove}
        className="shrink-0 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </span>
  );
}
