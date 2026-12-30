// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { INVOICE_DISCOUNT_MAX_FIXED_CENTS } from '@evtivity/lib/invoice-discount';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { formatCents } from '@/lib/formatting';
import {
  discountAmountCents,
  normalizeDiscountPercent,
  percentDiscountCents,
} from '@/lib/invoice-discount';
import type { DiscountErrors, DiscountForm, DiscountKind } from '@/lib/invoice-discount';
import { FormField } from '@/components/ui/form-field';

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
        <FormField id="billing-discount-kind" label={t('fleets.billing.discount.kind')}>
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
        </FormField>
        {value.kind === 'percent' && (
          <FormField
            id="billing-discount-percent"
            label={t('fleets.billing.discount.percentLabel')}
            error={
              showErrors && errors.percent === true
                ? t('fleets.billing.discount.percentInvalid')
                : undefined
            }
          >
            <DecimalInput
              id="billing-discount-percent"
              decimalScale={2}
              value={value.percent}
              onChange={(percent) => {
                set({ percent });
              }}
            />
          </FormField>
        )}
        {value.kind === 'fixed' && (
          <FormField
            id="billing-discount-amount"
            label={
              <>
                {t('fleets.billing.discount.amountLabel')}({currency})
              </>
            }
            error={
              showErrors && errors.amount === true
                ? t('fleets.billing.discount.amountInvalid', {
                    min: formatCents(1, currency),
                    max: formatCents(INVOICE_DISCOUNT_MAX_FIXED_CENTS, currency),
                  })
                : undefined
            }
          >
            <DecimalInput
              id="billing-discount-amount"
              decimalScale={2}
              value={value.amount}
              onChange={(amount) => {
                set({ amount });
              }}
            />
          </FormField>
        )}
        {value.kind !== '' && (
          <FormField
            id="billing-discount-label"
            label={t('fleets.billing.discount.labelLabel')}
            help={t('fleets.billing.discount.labelHelp')}
            error={
              showErrors && errors.label === true
                ? t('fleets.billing.discount.labelInvalid')
                : undefined
            }
            className="md:col-span-2"
          >
            <Input
              id="billing-discount-label"
              value={value.label}
              invalid={showErrors && errors.label === true}
              onChange={(e) => {
                set({ label: e.target.value });
              }}
            />
          </FormField>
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
