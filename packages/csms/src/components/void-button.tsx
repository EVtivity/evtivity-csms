// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Ban } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface VoidButtonProps {
  access: WriteAccess;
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
  access,
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: VoidButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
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
