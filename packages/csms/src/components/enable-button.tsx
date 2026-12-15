// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Power } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface EnableButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  size?: 'default' | 'header';
}

/** Turns something back on (a station, an account): success color with a power icon. */
export function EnableButton({
  access,
  label,
  onClick,
  disabled,
  size,
  type = 'button',
}: EnableButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button type={type} variant="success" size={size} onClick={onClick} disabled={disabled}>
      <Power className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
