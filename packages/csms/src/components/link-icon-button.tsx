// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ExternalLink } from 'lucide-react';
import { IconActionButton } from '@/components/ui/icon-action-button';

interface LinkIconButtonProps {
  href: string;
  title: string;
  disabled?: boolean | undefined;
}

/** Opens an external URL in a new tab. */
export function LinkIconButton({ href, title, disabled }: LinkIconButtonProps): React.JSX.Element {
  return <IconActionButton icon={ExternalLink} href={href} title={title} disabled={disabled} />;
}
