// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Unlink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface DetachButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Ends a link between two records (unpair a payment terminal, detach a SIM): outline with an unlink icon. */
export function DetachButton({
  access,
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: DetachButtonProps): React.JSX.Element | null {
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
      <Unlink className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
