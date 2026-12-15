// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Trash2 } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

/**
 * Removes or deletes a row or item (behind a confirmation where it deletes).
 */
export function RemoveIconButton({
  access,
  ...props
}: NamedIconButtonProps & { access: WriteAccess }): React.JSX.Element | null {
  if (!useWriteAllowed(access)) return null;
  return <IconActionButton {...props} icon={Trash2} />;
}
