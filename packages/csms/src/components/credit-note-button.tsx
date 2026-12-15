// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { FileMinus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface CreditNoteButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Issues a credit note against an invoice. Red, so it opens a confirmation dialog first. */
export function CreditNoteButton({
  access,
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: CreditNoteButtonProps): React.JSX.Element | null {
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
      <FileMinus className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
