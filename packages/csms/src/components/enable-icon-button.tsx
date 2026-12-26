// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Power } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

/** Turns something on for one row (dynamic QR codes of a station). */
export function EnableIconButton({
  access,
  ...props
}: NamedIconButtonProps & { access: WriteAccess }): React.JSX.Element | null {
  if (!useWriteAllowed(access)) return null;
  return <IconActionButton {...props} icon={Power} />;
}
