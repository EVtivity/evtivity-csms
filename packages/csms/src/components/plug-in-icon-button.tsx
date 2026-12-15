// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Plug } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface PlugInIconButtonProps extends NamedIconButtonProps {
  access: WriteAccess;
  isPending?: boolean | undefined;
}

/**
 * Plugs a simulated car in; pulses while pending.
 */
export function PlugInIconButton({
  access,
  isPending,
  ...props
}: PlugInIconButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return <IconActionButton {...props} icon={Plug} pending={isPending === true ? 'pulse' : false} />;
}
