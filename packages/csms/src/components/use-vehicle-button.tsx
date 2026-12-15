// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PlugZap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface UseVehicleButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

/**
 * "Use This Vehicle for Plug-In Charging": stores the vehicle id a charger
 * sent on the driver's vehicle (Autocharge). Primary action, plug icon.
 */
export function UseVehicleButton({
  access,
  label,
  onClick,
  disabled,
  type = 'button',
}: UseVehicleButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button type={type} size="wrap" onClick={onClick} disabled={disabled}>
      <PlugZap className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
