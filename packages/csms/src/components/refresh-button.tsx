// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface RefreshButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  isPending?: boolean;
  /** Tells why the button is disabled (a tooltip on hover). */
  title?: string | undefined;
}

export function RefreshButton({
  label,
  onClick,
  disabled,
  isPending,
  title,
  type = 'button',
}: RefreshButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="outline"
      className="gap-1.5"
      disabled={disabled === true || isPending === true}
      onClick={onClick}
      title={title}
    >
      <RefreshCw className={`h-4 w-4 ${isPending === true ? 'animate-spin' : ''}`} />
      {label}
    </Button>
  );
}
