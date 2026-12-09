// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Ban } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface VoidButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Voids an invoice or a payment authorization. Red, so it opens a confirmation dialog first. */
export function VoidButton({
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: VoidButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="destructive"
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <Ban className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
