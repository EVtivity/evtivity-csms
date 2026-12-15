// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Unplug } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface UnplugIconButtonProps extends NamedIconButtonProps {
  access: WriteAccess;
  isPending?: boolean | undefined;
}

/**
 * Unplugs a simulated car; pulses while pending.
 */
export function UnplugIconButton({
  access,
  isPending,
  ...props
}: UnplugIconButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <IconActionButton {...props} icon={Unplug} pending={isPending === true ? 'pulse' : false} />
  );
}
