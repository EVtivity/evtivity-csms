// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface PrintButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Prints a document (an invoice): outline with a printer icon. */
export function PrintButton({
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: PrintButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="outline"
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <Printer className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
