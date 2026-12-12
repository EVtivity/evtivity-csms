// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { FilePlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { cn } from '@/lib/utils';

interface GenerateButtonProps {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
  type?: 'button' | 'submit';
  /** Layout classes only (width, placement), never size or colors. */
  className?: string;
}

export function GenerateButton({
  label,
  onClick,
  disabled,
  pending = false,
  type = 'button',
  className,
}: GenerateButtonProps): React.JSX.Element {
  return (
    <Button
      className={cn('relative gap-1.5', className)}
      onClick={onClick}
      disabled={disabled === true || pending}
      type={type}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-1.5">
          <FilePlus className="h-4 w-4" aria-hidden="true" />
          {label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
