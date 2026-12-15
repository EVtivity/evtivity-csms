// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Plus } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

/**
 * Adds an item (an icon-only create).
 */
export function AddIconButton({
  access,
  ...props
}: NamedIconButtonProps & { access: WriteAccess }): React.JSX.Element | null {
  if (!useWriteAllowed(access)) return null;
  return <IconActionButton {...props} icon={Plus} />;
}
