// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface MakeDefaultButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Layout classes only (width, grow), never size or colors. */
  className?: string;
}

/** Makes a record the default one of its kind (a saved credit card): outline with a star icon. */
export function MakeDefaultButton({
  label,
  onClick,
  disabled,
  className,
  type = 'button',
}: MakeDefaultButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="outline"
      className={cn('gap-2', className)}
      onClick={onClick}
      disabled={disabled}
    >
      <Star className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
