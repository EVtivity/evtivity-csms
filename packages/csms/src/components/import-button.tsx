// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface ImportButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
}

export function ImportButton({
  access,
  label,
  onClick,
  disabled,
  pending = false,
  type = 'button',
}: ImportButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      type={type}
      variant="outline"
      className="relative gap-1.5"
      onClick={onClick}
      disabled={disabled === true || pending}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-1.5">
          <Upload className="h-4 w-4" aria-hidden="true" />
          {label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
