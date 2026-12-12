// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ArrowUp } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

/**
 * Moves a row one place up.
 */
export function MoveUpIconButton(props: NamedIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={ArrowUp} />;
}
