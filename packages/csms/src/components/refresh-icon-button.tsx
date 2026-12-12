// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { RefreshCw } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

interface RefreshIconButtonProps extends NamedIconButtonProps {
  isPending?: boolean | undefined;
}

/**
 * Reads the current state again; spins while pending.
 */
export function RefreshIconButton({
  isPending,
  ...props
}: RefreshIconButtonProps): React.JSX.Element {
  return (
    <IconActionButton {...props} icon={RefreshCw} pending={isPending === true ? 'spin' : false} />
  );
}
