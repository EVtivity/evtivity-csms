// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface UploadButtonProps {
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

/** Opens a file picker or an upload dialog (a logo, station images, a CA certificate): an upload icon. */
export function UploadButton({
  label,
  onClick,
  variant = 'outline',
  disabled,
  size,
  type = 'button',
}: UploadButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      className="gap-1.5"
      onClick={onClick}
      disabled={disabled}
    >
      <Upload className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
