// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { cn } from '@/lib/utils';

interface UploadButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  /** `default` (the brand blue) when it is the main action of its area, else `outline`. */
  variant?: 'default' | 'outline';
  disabled?: boolean;
  /** Spans the width of its container. */
  fullWidth?: boolean;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
}

/** Opens a file picker (the avatar image): an upload icon. The CSMS holds its own copy. */
export function UploadButton({
  label,
  onClick,
  variant = 'outline',
  disabled,
  fullWidth = false,
  pending = false,
  type = 'button',
}: UploadButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant={variant}
      className={cn('relative gap-2', fullWidth && 'w-full')}
      onClick={onClick}
      disabled={disabled === true || pending}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-2">
          <Upload className="h-4 w-4" aria-hidden="true" />
          {label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
