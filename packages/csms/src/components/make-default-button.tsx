// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Star } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface MakeDefaultButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Makes a record the default or main one of its kind (a template, the main image): outline with a star icon. */
export function MakeDefaultButton({
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: MakeDefaultButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="outline"
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <Star className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
