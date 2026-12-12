// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId } from 'react';
import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { Toggle, type ToggleProps } from '@/components/ui/toggle';

export interface SettingToggleRowProps extends Omit<ToggleProps, 'children' | 'size' | 'id'> {
  /** The setting's name: the row label, the switch's name and, with `confirm`, the confirmation's. */
  label: string;
  /** One help sentence under the label. */
  description?: React.ReactNode;
  /** `warning` or `destructive` when the description says why the switch is locked (a missing provider). */
  descriptionTone?: 'muted' | 'warning' | 'destructive';
  /** The switch id, so a test or another label can reach it. */
  id?: string | undefined;
  /** What stops when the setting is off, named in the confirmation. */
  offDescription?: string | undefined;
  /**
   * True (default) on Settings: turning it off asks first (`ConfirmToggle`).
   * False for a switch outside Settings (the plain `Toggle`).
   */
  confirm?: boolean;
  /** More content under the description (a link, a note). */
  extra?: React.ReactNode;
  /** Layout classes only (grid span), never colors or size. */
  rowClassName?: string | undefined;
}

/**
 * The bordered settings row: the label and its help sentence on the left, the
 * large switch on the right.
 */
export function SettingToggleRow({
  label,
  description,
  descriptionTone = 'muted',
  id,
  offDescription,
  confirm = true,
  extra,
  rowClassName,
  ...toggle
}: SettingToggleRowProps): React.JSX.Element {
  const fallbackId = useId();
  const switchId = id ?? fallbackId;
  const descriptionId = `${switchId}-description`;
  const describedBy = description != null ? descriptionId : undefined;
  return (
    <div
      className={cn('flex items-center justify-between gap-4 rounded-lg border p-4', rowClassName)}
    >
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={switchId} className="leading-6">
          {label}
        </Label>
        {description != null && (
          <p
            id={descriptionId}
            className={cn(
              'text-xs',
              descriptionTone === 'warning' && 'text-warning-text',
              descriptionTone === 'destructive' && 'text-destructive',
              descriptionTone === 'muted' && 'text-muted-foreground',
            )}
          >
            {description}
          </p>
        )}
        {extra}
      </div>
      {confirm ? (
        <ConfirmToggle
          {...toggle}
          id={switchId}
          aria-label={label}
          aria-describedby={describedBy}
          label={label}
          {...(offDescription != null ? { offDescription } : {})}
          size="lg"
        />
      ) : (
        <Toggle
          {...toggle}
          id={switchId}
          aria-label={label}
          aria-describedby={describedBy}
          size="lg"
        />
      )}
    </div>
  );
}
