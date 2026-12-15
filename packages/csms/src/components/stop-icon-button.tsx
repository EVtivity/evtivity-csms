// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CircleStop } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface StopIconButtonProps extends NamedIconButtonProps {
  access: WriteAccess;
  isPending?: boolean | undefined;
}

/**
 * Stops something running; red, pulses while pending.
 */
export function StopIconButton({
  access,
  isPending,
  ...props
}: StopIconButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <IconActionButton
      {...props}
      icon={CircleStop}
      pending={isPending === true ? 'pulse' : false}
      tone="destructive"
    />
  );
}
