// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CircleStop } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { cn } from '@/lib/utils';

interface StopButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** `lg` for the full-width Stop Charging call to action of a session page. */
  size?: 'default' | 'lg';
  /** Spans the width of its container. */
  fullWidth?: boolean;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
}

/**
 * Stops something running (a charging session): destructive color, stop icon. The
 * CSMS holds its own copy. The icon and label sit in one block `flex` row inside
 * `ButtonPendingLabel`.
 */
export function StopButton({
  label,
  onClick,
  disabled,
  size,
  fullWidth = false,
  pending = false,
  type = 'button',
}: StopButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="destructive"
      size={size}
      className={cn('relative gap-2', fullWidth && 'w-full')}
      onClick={onClick}
      disabled={disabled === true || pending}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-2">
          <CircleStop className={size === 'lg' ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
          {label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
