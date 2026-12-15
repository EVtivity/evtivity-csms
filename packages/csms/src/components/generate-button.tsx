// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { FilePlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { PHONE_COMPACT_BUTTON_LABEL } from '@/components/compact-button-label';
import { cn } from '@/lib/utils';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface GenerateButtonProps {
  access: WriteAccess;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
  type?: 'button' | 'submit';
  /**
   * Shows the icon only below `sm`, where the label does not fit beside a field in a card header
   * on a phone (Unbilled Sessions). The label stays for screen readers and as the `title`.
   */
  phoneCompact?: boolean;
  /** Layout classes only (width, placement), never size or colors. */
  className?: string;
}

export function GenerateButton({
  access,
  label,
  onClick,
  disabled,
  pending = false,
  type = 'button',
  phoneCompact = false,
  className,
}: GenerateButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      className={cn('relative gap-1.5', className)}
      onClick={onClick}
      disabled={disabled === true || pending}
      type={type}
      title={phoneCompact ? label : undefined}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-1.5">
          <FilePlus className="h-4 w-4" aria-hidden="true" />
          {phoneCompact ? <span className={PHONE_COMPACT_BUTTON_LABEL}>{label}</span> : label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
