// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface VerifyButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Confirms a link after a check (Confirm SIM on the SIM and station connectivity tabs): outline with a shield check icon. */
export function VerifyButton({
  access,
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: VerifyButtonProps): React.JSX.Element | null {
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
      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
