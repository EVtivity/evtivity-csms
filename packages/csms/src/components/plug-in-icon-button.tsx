// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Plug } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

interface PlugInIconButtonProps extends NamedIconButtonProps {
  isPending?: boolean | undefined;
}

/**
 * Plugs a simulated car in; pulses while pending.
 */
export function PlugInIconButton({
  isPending,
  ...props
}: PlugInIconButtonProps): React.JSX.Element {
  return <IconActionButton {...props} icon={Plug} pending={isPending === true ? 'pulse' : false} />;
}
