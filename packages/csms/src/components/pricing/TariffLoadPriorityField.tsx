// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import {
  DEFAULT_TARIFF_LOAD_PRIORITY,
  TARIFF_LOAD_PRIORITY_RANGE,
} from '@evtivity/lib/load-allocation';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** The field's starting value: a tariff's stored priority, else the default. */
export function tariffLoadPriorityInput(value: number | null | undefined): string {
  return String(value ?? DEFAULT_TARIFF_LOAD_PRIORITY);
}

/** The validation error key of a Load Management Priority value, or null. */
export function tariffLoadPriorityError(value: string): 'pricing.loadPriorityRange' | null {
  const n = Number(value);
  if (
    value.trim() === '' ||
    !Number.isInteger(n) ||
    n < TARIFF_LOAD_PRIORITY_RANGE.min ||
    n > TARIFF_LOAD_PRIORITY_RANGE.max
  ) {
    return 'pricing.loadPriorityRange';
  }
  return null;
}

/** Load Management Priority of a tariff form, 1 (lowest) to 10 (highest). */
export function TariffLoadPriorityField({
  value,
  onChange,
  idPrefix,
  showError,
}: {
  value: string;
  onChange: (next: string) => void;
  idPrefix: string;
  /** Show the validation error (after the first submit). */
  showError: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const error = showError ? tariffLoadPriorityError(value) : null;
  const hintId = `${idPrefix}-load-priority-hint`;
  return (
    <div className="space-y-2">
      <Label htmlFor={`${idPrefix}-load-priority`} className="leading-6">
        {t('pricing.loadPriority')}
      </Label>
      <Input
        id={`${idPrefix}-load-priority`}
        type="number"
        inputMode="numeric"
        step={1}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        aria-describedby={hintId}
        aria-invalid={error != null}
        className={error != null ? 'border-destructive' : ''}
      />
      {error != null && <p className="text-sm text-destructive">{t(error)}</p>}
      <p id={hintId} className="text-xs text-muted-foreground">
        {t('pricing.loadPriorityHint')}
      </p>
    </div>
  );
}
