// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface EmailButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Sends or resends an email (an invoice, a portal invitation, a message to a contact): outline with a mail icon. */
export function EmailButton({
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: EmailButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="outline"
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <Mail className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
