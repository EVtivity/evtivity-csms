// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PlugZap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface UseVehicleButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Spans the width of its container (the session vehicle card). */
  fullWidth?: boolean;
}

/**
 * "Use This Vehicle for Plug-In Charging": stores the vehicle id a charger sent
 * on the driver's vehicle (Autocharge). Primary action, plug icon. The CSMS
 * holds its own copy.
 */
export function UseVehicleButton({
  label,
  onClick,
  disabled,
  fullWidth = false,
  type = 'button',
}: UseVehicleButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      className={cn('gap-2', fullWidth && 'w-full')}
      onClick={onClick}
      disabled={disabled}
    >
      <PlugZap className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
