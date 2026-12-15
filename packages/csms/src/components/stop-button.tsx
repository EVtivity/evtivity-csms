// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CircleStop } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface StopButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  size?: 'default' | 'header';
}

/** Stops something running (a charging session): destructive color, stop icon. */
export function StopButton({
  access,
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: StopButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button type={type} variant="destructive" size={size} onClick={onClick} disabled={disabled}>
      <CircleStop className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
