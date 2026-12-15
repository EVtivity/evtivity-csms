// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { cn } from '@/lib/utils';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface StartButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
  ariaLabel?: string;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
  /** Layout classes only (width, placement, grid span), never size or colors. */
  className?: string;
}

export function StartButton({
  access,
  label,
  onClick,
  disabled,
  type = 'button',
  testId,
  ariaLabel,
  pending = false,
  className,
}: StartButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      type={type}
      className={cn('relative gap-1.5', className)}
      disabled={disabled === true || pending}
      onClick={onClick}
      data-testid={testId}
      aria-label={ariaLabel}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-1.5">
          <Play className="h-4 w-4" aria-hidden="true" />
          {label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
