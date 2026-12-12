// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Plus } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

/**
 * Adds an item (an icon-only create).
 */
export function AddIconButton(props: NamedIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={Plus} />;
}
