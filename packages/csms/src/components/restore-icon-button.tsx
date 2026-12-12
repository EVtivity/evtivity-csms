// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ArchiveRestore } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

/**
 * Restores a retired EVSE or connector.
 */
export function RestoreIconButton(props: NamedIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={ArchiveRestore} />;
}
