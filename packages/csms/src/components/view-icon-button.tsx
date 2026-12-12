// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Eye } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

/**
 * Opens a read-only view of a row (a charging profile, a payload).
 */
export function ViewIconButton(props: NamedIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={Eye} />;
}
