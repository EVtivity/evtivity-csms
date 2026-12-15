// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonSpinner } from '@/components/ui/button-spinner';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface ConfirmButtonProps {
  access: WriteAccess;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pending?: boolean;
  size?: 'default' | 'sm';
  testId?: string;
}

/** Approves a suggested change (an AI action): success color with a check icon. */
export function ConfirmButton({
  access,
  label,
  onClick,
  disabled,
  pending = false,
  size,
  testId,
}: ConfirmButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      type="button"
      variant="success"
      size={size}
      onClick={onClick}
      disabled={disabled === true || pending}
      data-testid={testId}
    >
      {pending ? <ButtonSpinner /> : <Check className="h-4 w-4" aria-hidden="true" />}
      {label}
    </Button>
  );
}
