// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CircleCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface MarkPaidButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Records a payment received outside the system for an invoice: outline with a check icon. */
export function MarkPaidButton({
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: MarkPaidButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="outline"
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <CircleCheck className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
