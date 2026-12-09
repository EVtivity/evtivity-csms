// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface DownloadButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  /** `default` (the brand blue) when it is the main action of its area, else `outline`. */
  variant?: 'default' | 'outline';
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons (CSMS only). */
  size?: 'default' | 'sm' | 'header';
  /** Spans the width of its container (portal cards on phones). */
  fullWidth?: boolean;
  testId?: string;
}

/**
 * Downloads a file (an invoice PDF, an e-invoice, recovery codes, a QR code).
 * The portal holds the same file without the CSMS-only `header` size. `gap-2`
 * spaces the icon in the portal, whose Button has no gap of its own.
 */
export function DownloadButton({
  label,
  onClick,
  variant = 'outline',
  disabled,
  size,
  fullWidth = false,
  testId,
  type = 'button',
}: DownloadButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      className={fullWidth ? 'w-full gap-2' : 'gap-2'}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
    >
      <Download className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
