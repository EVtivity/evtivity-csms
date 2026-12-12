// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Minus } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

/**
 * Takes an item out of a group without deleting it, the counterpart of
 * `AddIconButton` (Remove EVSE on a station unit card, zoom out).
 */
export function MinusIconButton(props: NamedIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={Minus} />;
}
