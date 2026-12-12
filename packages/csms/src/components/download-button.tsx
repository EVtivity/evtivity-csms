// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { cn } from '@/lib/utils';

interface DownloadButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  /** Optional for a `submit` button, whose form handles the press. */
  onClick?: () => void;
  /** `default` (the brand blue) when it is the main action of its area, else `outline`. */
  variant?: 'default' | 'outline';
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons (CSMS only). */
  size?: 'default' | 'sm' | 'header';
  /** Spans the width of its container (portal cards on phones). */
  fullWidth?: boolean;
  testId?: string;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
  /** Layout classes only (width, placement), never size or colors. */
  className?: string;
}

/**
 * Downloads a file (an invoice PDF, an e-invoice, recovery codes, a QR code).
 * The portal holds the same file without the CSMS-only `header` size. `gap-2`
 * spaces the icon in the portal, whose Button has no gap of its own. The icon
 * and the label sit in one block `flex` row inside `ButtonPendingLabel`: a bare
 * icon in that label span is a block (Tailwind preflight sets
 * `svg { display: block }`) and stacks above the text.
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
  pending = false,
  className,
}: DownloadButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      className={cn('relative gap-2', fullWidth && 'w-full', className)}
      onClick={onClick}
      disabled={disabled === true || pending}
      data-testid={testId}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-2">
          <Download className="h-4 w-4" aria-hidden="true" />
          {label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
