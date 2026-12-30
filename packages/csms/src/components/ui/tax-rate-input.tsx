// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { useFieldLocked } from '@/components/ui/field-lock';
import { formatDecimal } from '@/lib/formatting';
import { percentOfRate, rateOfPercent } from '@/lib/tax-rate';

interface TaxRateInputProps {
  id: string;
  /** The rate as the API stores it, a fraction ("0.19"), or '' for no tax. */
  value: string;
  onChange: (rate: string) => void;
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
}

/**
 * A tax rate typed in percent (19 for 19 %). The form and the API keep the
 * fraction. Empty means no tax, and the empty field says so.
 */
export function TaxRateInput({
  id,
  value,
  onChange,
  ...rest
}: TaxRateInputProps): React.JSX.Element {
  const { t } = useTranslation();
  const locked = useFieldLocked();
  // The typed text, so "19." or "7,0" stays as typed; another rate from outside replaces it.
  const [typed, setTyped] = useState(() => percentOfRate(value));
  const shown = rateOfPercent(typed) === value ? typed : percentOfRate(value);
  // 0.19 typed for 19 %: the fraction is a legal rate, so ask instead of refusing it.
  const percent = Number(typed);
  const meant = shown === typed && percent > 0 && percent < 1 ? percentOfRate(typed).trim() : null;
  const input = (
    <DecimalInput
      id={id}
      value={shown}
      onChange={(percent) => {
        setTyped(percent);
        onChange(rateOfPercent(percent));
      }}
      placeholder={t('pricing.noTax')}
      {...rest}
    />
  );
  if (meant == null || locked) return input;
  return (
    <>
      {input}
      <p className="text-sm text-warning-text" data-testid={`${id}-small`}>
        {t('pricing.taxRateSmall', { rate: formatDecimal(typed) })}{' '}
        <Button
          type="button"
          variant="link"
          size="inline"
          onClick={() => {
            setTyped(meant);
            onChange(rateOfPercent(meant));
          }}
        >
          {t('pricing.taxRateMeant', { rate: formatDecimal(meant) })}
        </Button>
      </p>
    </>
  );
}
