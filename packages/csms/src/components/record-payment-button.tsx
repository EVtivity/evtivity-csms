// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Banknote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface RecordPaymentButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Records money that arrived for an invoice (a part, the whole or more): outline with a banknote. */
export function RecordPaymentButton({
  access,
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: RecordPaymentButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      type={type}
      variant="outline"
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <Banknote className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
