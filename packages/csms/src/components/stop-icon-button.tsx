// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CircleStop } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

interface StopIconButtonProps extends NamedIconButtonProps {
  isPending?: boolean | undefined;
}

/**
 * Stops something running; red, pulses while pending.
 */
export function StopIconButton({ isPending, ...props }: StopIconButtonProps): React.JSX.Element {
  return (
    <IconActionButton
      {...props}
      icon={CircleStop}
      pending={isPending === true ? 'pulse' : false}
      tone="destructive"
    />
  );
}
