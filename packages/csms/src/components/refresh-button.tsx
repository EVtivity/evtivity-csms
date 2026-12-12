// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { COMPACT_BUTTON_LABEL } from '@/components/compact-button-label';
import { cn } from '@/lib/utils';

interface RefreshButtonProps {
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** While true the button is disabled and its icon spins (a read from a station). */
  isPending?: boolean;
  /** While true the button is disabled and shows the pending ring over its label. */
  pending?: boolean;
  /** Tells why the button is disabled (a tooltip on hover). Defaults to the label when `compact`. */
  title?: string | undefined;
  size?: 'default' | 'sm';
  /**
   * Shows the icon only between `sm` and 85rem, where the label does not fit beside a search
   * field in a tab toolbar (the station Configurations tab). The label stays for screen readers
   * and as the `title`.
   */
  compact?: boolean;
  /** Layout classes only (width, placement), never size or colors. */
  className?: string;
  testId?: string | undefined;
}

/**
 * Reads the current state back (Refresh from Station, Refresh Status). The icon and the label sit
 * in one `flex` row inside `ButtonPendingLabel`.
 */
export function RefreshButton({
  label,
  onClick,
  disabled,
  isPending,
  pending = false,
  title,
  size,
  compact = false,
  className,
  testId,
  type = 'button',
}: RefreshButtonProps): React.JSX.Element {
  return (
    <Button
      type={type}
      variant="outline"
      size={size}
      className={cn('relative gap-1.5', className)}
      disabled={disabled === true || isPending === true || pending}
      onClick={onClick}
      title={title ?? (compact ? label : undefined)}
      data-testid={testId}
    >
      <ButtonPendingLabel pending={pending}>
        <span className="flex items-center gap-1.5">
          <RefreshCw
            className={`h-4 w-4 ${isPending === true ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          {compact ? <span className={COMPACT_BUTTON_LABEL}>{label}</span> : label}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
