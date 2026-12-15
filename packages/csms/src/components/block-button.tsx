// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Ban, CircleCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface BlockButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

/** Blocks something from being used (a vehicle's ids at every start): destructive, ban icon. */
export function BlockButton({
  access,
  label,
  onClick,
  disabled,
  type = 'button',
}: BlockButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button type={type} variant="destructive" onClick={onClick} disabled={disabled}>
      <Ban className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}

/** Lifts a block: outline, check icon. */
export function UnblockButton({
  access,
  label,
  onClick,
  disabled,
  type = 'button',
}: BlockButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button type={type} variant="outline" onClick={onClick} disabled={disabled}>
      <CircleCheck className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
