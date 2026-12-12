// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { History } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

/**
 * Opens the history of a row, or toggles a history view.
 */
export function HistoryIconButton(props: NamedIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={History} />;
}
