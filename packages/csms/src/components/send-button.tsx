// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface SendButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  /** `default` (the brand blue) when it is the main action of its area, else `outline`. */
  variant?: 'default' | 'outline';
  disabled?: boolean;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
}

export function SendButton({
  access,
  label,
  onClick,
  variant = 'default',
  disabled,
  pending = false,
  type = 'button',
}: SendButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      type={type}
      variant={variant}
      className="relative gap-1.5"
      disabled={disabled === true || pending}
      onClick={onClick}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-1.5">
          <Send className="h-4 w-4" aria-hidden="true" />
          {label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
