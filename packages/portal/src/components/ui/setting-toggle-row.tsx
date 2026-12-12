// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { Toggle, type ToggleProps } from '@/components/ui/toggle';

export interface SettingToggleRowProps extends Omit<ToggleProps, 'children' | 'size' | 'id'> {
  /** The setting's name: the row label and, unless `aria-label` says more, the switch's name. */
  label: string;
  /** One help sentence under the label. */
  description?: React.ReactNode;
  /** The switch id, so a test or another label can reach it. */
  id?: string | undefined;
}

/**
 * The bordered switch row of the portal (Autocharge on a vehicle): the label and
 * its help sentence on the left, the switch on the right. The CSMS has its own
 * `SettingToggleRow` (larger, with the Settings confirmation).
 */
export function SettingToggleRow({
  label,
  description,
  id,
  'aria-label': ariaLabel,
  ...toggle
}: SettingToggleRowProps): React.JSX.Element {
  const fallbackId = useId();
  const switchId = id ?? fallbackId;
  const descriptionId = `${switchId}-description`;
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border p-3">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={switchId} className="leading-5">
          {label}
        </Label>
        {description != null && (
          <p id={descriptionId} className="text-xs text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <Toggle
        {...toggle}
        id={switchId}
        aria-label={ariaLabel ?? label}
        aria-describedby={description != null ? descriptionId : undefined}
      />
    </div>
  );
}
