// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

/**
 * Closes or dismisses a panel, drawer or notice.
 */
export function CloseIconButton(props: NamedIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={X} />;
}
