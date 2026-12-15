// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { COMPACT_BUTTON_LABEL } from '@/components/compact-button-label';
import { cn } from '@/lib/utils';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface UploadButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  /** `default` (the brand blue) when it is the main action of its area, else `outline`. */
  variant?: 'default' | 'outline';
  disabled?: boolean;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'sm' | 'header';
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
  /** Tells why the button is disabled (a tooltip on hover). Defaults to the label when `compact`. */
  title?: string | undefined;
  /**
   * Shows the icon only between `sm` and 85rem, where the label does not fit beside a search
   * field in a tab toolbar (the station Configurations tab). The label stays for screen readers
   * and as the `title`.
   */
  compact?: boolean;
  /** Layout classes only (width, placement), never size or colors. */
  className?: string;
}

/**
 * Opens a file picker or an upload dialog (a logo, station images, a CA certificate, the invoice
 * letterhead): an upload icon. The icon and label sit in one `flex` row inside `ButtonPendingLabel`.
 */
export function UploadButton({
  access,
  label,
  onClick,
  variant = 'outline',
  disabled,
  size,
  type = 'button',
  pending = false,
  title,
  compact = false,
  className,
}: UploadButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      className={cn('relative gap-1.5', className)}
      onClick={onClick}
      disabled={disabled === true || pending}
      title={title ?? (compact ? label : undefined)}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-1.5">
          <Upload className="h-4 w-4" aria-hidden="true" />
          {compact ? <span className={COMPACT_BUTTON_LABEL}>{label}</span> : label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
