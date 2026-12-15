// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface AttachButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  /** `default` (the brand blue) when it is the main action of its area, else `outline`. */
  variant?: 'default' | 'outline';
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/** Links two records (pair a payment terminal with a station, attach a SIM): a link icon. */
export function AttachButton({
  access,
  label,
  onClick,
  variant = 'outline',
  disabled,
  size,
  type = 'button',
}: AttachButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <Link2 className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
