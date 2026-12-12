// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Unplug } from 'lucide-react';
import { IconActionButton, type NamedIconButtonProps } from '@/components/ui/icon-action-button';

interface UnplugIconButtonProps extends NamedIconButtonProps {
  isPending?: boolean | undefined;
}

/**
 * Unplugs a simulated car; pulses while pending.
 */
export function UnplugIconButton({
  isPending,
  ...props
}: UnplugIconButtonProps): React.JSX.Element {
  return (
    <IconActionButton {...props} icon={Unplug} pending={isPending === true ? 'pulse' : false} />
  );
}
