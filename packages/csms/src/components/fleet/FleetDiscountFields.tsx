// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { formatCents } from '@/lib/formatting';
import {
  discountAmountCents,
  normalizeDiscountPercent,
  percentDiscountCents,
} from '@/lib/invoice-discount';
import type { DiscountErrors, DiscountForm, DiscountKind } from '@/lib/invoice-discount';

interface Props {
  value: DiscountForm;
  onChange: (value: DiscountForm) => void;
  errors: DiscountErrors;
  showErrors: boolean;
  currency: string;
}

const EXAMPLE_NET_CENTS = 2_000;

/** The fleet invoice discount: none, a percent of each line, or a fixed amount per session. */
export function FleetDiscountFields({
  value,
  onChange,
  errors,
  showErrors,
  currency,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const set = (patch: Partial<DiscountForm>): void => {
    onChange({ ...value, ...patch });
  };
  const percent = normalizeDiscountPercent(value.percent);
  const fixed = discountAmountCents(value.amount);
  let example: string | null = null;
  if (value.kind === 'percent' && percent != null) {
    const discount = percentDiscountCents(EXAMPLE_NET_CENTS, percent);
    example = t('fleets.billing.discount.examplePercent', {
      net: formatCents(EXAMPLE_NET_CENTS, currency),
      discount: formatCents(discount, currency),
      after: formatCents(EXAMPLE_NET_CENTS - discount, currency),
    });
  } else if (value.kind === 'fixed' && fixed != null) {
    example = t('fleets.billing.discount.exampleFixed', { discount: formatCents(fixed, currency) });
  }

  return (
    <fieldset className="min-w-0 space-y-4" data-testid="fleet-discount-fields">
      <legend className="text-sm font-medium">{t('fleets.billing.discount.title')}</legend>
      <p className="text-xs text-muted-foreground">{t('fleets.billing.discount.help')}</p>
      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="billing-discount-kind">{t('fleets.billing.discount.kind')}</Label>
          <Select
            id="billing-discount-kind"
            value={value.kind}
            onChange={(e) => {
              set({ kind: e.target.value as DiscountKind });
            }}
          >
            <option value="">{t('fleets.billing.discount.none')}</option>
            <option value="percent">{t('fleets.billing.discount.percent')}</option>
            <option value="fixed">{t('fleets.billing.discount.fixed')}</option>
          </Select>
        </div>
        {value.kind === 'percent' && (
          <div className="space-y-2">
            <Label htmlFor="billing-discount-percent">
              {t('fleets.billing.discount.percentLabel')}
            </Label>
            <Input
              id="billing-discount-percent"
              inputMode="decimal"
              value={value.percent}
              className={showErrors && errors.percent === true ? 'border-destructive' : ''}
              onChange={(e) => {
                set({ percent: e.target.value });
              }}
            />
            {showErrors && errors.percent === true && (
              <p className="text-sm text-destructive">
                {t('fleets.billing.discount.percentInvalid')}
              </p>
            )}
          </div>
        )}
        {value.kind === 'fixed' && (
          <div className="space-y-2">
            <Label htmlFor="billing-discount-amount">
              {t('fleets.billing.discount.amountLabel')} ({currency})
            </Label>
            <Input
              id="billing-discount-amount"
              inputMode="decimal"
              value={value.amount}
              className={showErrors && errors.amount === true ? 'border-destructive' : ''}
              onChange={(e) => {
                set({ amount: e.target.value });
              }}
            />
            {showErrors && errors.amount === true && (
              <p className="text-sm text-destructive">
                {t('fleets.billing.discount.amountInvalid')}
              </p>
            )}
          </div>
        )}
        {value.kind !== '' && (
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="billing-discount-label">
              {t('fleets.billing.discount.labelLabel')}
            </Label>
            <Input
              id="billing-discount-label"
              value={value.label}
              aria-describedby="billing-discount-label-help"
              className={showErrors && errors.label === true ? 'border-destructive' : ''}
              onChange={(e) => {
                set({ label: e.target.value });
              }}
            />
            <p id="billing-discount-label-help" className="text-xs text-muted-foreground">
              {t('fleets.billing.discount.labelHelp')}
            </p>
            {showErrors && errors.label === true && (
              <p className="text-sm text-destructive">
                {t('fleets.billing.discount.labelInvalid')}
              </p>
            )}
          </div>
        )}
      </div>
      {example != null && (
        <p className="text-sm text-muted-foreground" data-testid="discount-example">
          {example}
        </p>
      )}
    </fieldset>
  );
}
