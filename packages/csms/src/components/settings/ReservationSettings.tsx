// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DecimalInput } from '@/components/ui/decimal-input';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave, type SettingEntries } from '@/hooks/use-settings-save';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { useCompanyTaxBasis } from '@/hooks/use-company-tax-basis';
import { DEFAULT_TAX_BASIS } from '@evtivity/lib/price-display';
import { requireNumberSettingRule } from '@evtivity/lib/number-settings';
import { SavedMessage } from '@/components/saved-message';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';
import {
  NumberSettingField,
  numberSettingText,
  numberSettingTextError,
} from './NumberSettingField';
import { preAuthAmountError } from './payment-amount-validation';

interface Props {
  settings: Record<string, unknown> | undefined;
}

interface ReservationValues {
  bufferMinutes: string;
  cancellationWindowMinutes: string;
  cancellationFee: string;
  maxHours: string;
}

const FEE_KEY = 'reservation.cancellationFeeCents';

/** The settings of the form, once every field is valid. */
function entriesOf(values: ReservationValues): SettingEntries {
  return {
    'reservation.bufferMinutes': Number(values.bufferMinutes),
    'reservation.cancellationWindowMinutes': Number(values.cancellationWindowMinutes),
    [FEE_KEY]: parseMajorInputToCents(values.cancellationFee),
    'reservation.maxHours': Number(values.maxHours),
  };
}

function feeError(text: string, t: TFunction): string | undefined {
  const { min, max } = requireNumberSettingRule(FEE_KEY);
  return preAuthAmountError(text, t, { minCents: min, maxCents: max });
}

export function ReservationSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();

  const { currency } = useCompanyCurrency();
  // The fee is entered in the company tax basis, like tariff prices.
  const taxBasis = useCompanyTaxBasis() ?? DEFAULT_TAX_BASIS;
  // Typed in the currency (major units), stored in cents. The fee is net: the
  // station tariff's tax rate is added when it is charged.
  const loaded = useMemo(() => {
    return {
      bufferMinutes: numberSettingText(settings, 'reservation.bufferMinutes'),
      cancellationWindowMinutes: numberSettingText(
        settings,
        'reservation.cancellationWindowMinutes',
      ),
      cancellationFee: centsToMajorInput(Number(numberSettingText(settings, FEE_KEY))),
      maxHours: numberSettingText(settings, 'reservation.maxHours'),
    };
  }, [settings]);
  // A settings reload replaces the values only while they are unedited.
  const [submitted, setSubmitted] = useState(false);
  const [values, setValues, takeNextLoad, base] = useLoadedValues<ReservationValues>(loaded, () => {
    setSubmitted(false);
  });
  const saveSettings = useSettingsSave(base);
  const { bufferMinutes, cancellationWindowMinutes, cancellationFee, maxHours } = values;
  const setBufferMinutes = (bufferMinutes: string): void => {
    setValues((v) => ({ ...v, bufferMinutes }));
  };
  const setCancellationWindowMinutes = (cancellationWindowMinutes: string): void => {
    setValues((v) => ({ ...v, cancellationWindowMinutes }));
  };
  const setCancellationFee = (cancellationFee: string): void => {
    setValues((v) => ({ ...v, cancellationFee }));
  };
  const setMaxHours = (maxHours: string): void => {
    setValues((v) => ({ ...v, maxHours }));
  };

  const mutation = useMutation({
    mutationFn: (vals: ReservationValues) => saveSettings(entriesOf(vals), entriesOf(base)),
    // Settled: keys written before a failed one are saved.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });
  const { isPending, isSuccess, isError } = mutation;

  function handleSave(): void {
    setSubmitted(true);
    const wrong =
      feeError(cancellationFee, t) != null ||
      numberSettingTextError('reservation.bufferMinutes', bufferMinutes, t) != null ||
      numberSettingTextError(
        'reservation.cancellationWindowMinutes',
        cancellationWindowMinutes,
        t,
      ) != null ||
      numberSettingTextError('reservation.maxHours', maxHours, t) != null;
    if (wrong) {
      mutation.reset();
      return;
    }
    const sent = values;
    mutation.mutate(sent, {
      onSuccess: () => {
        takeNextLoad(sent);
      },
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.reservationSettings')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSave();
          }}
          noValidate
          className="space-y-4"
        >
          <div className="grid gap-6 sm:grid-cols-2 items-start">
            <NumberSettingField
              settingKey="reservation.bufferMinutes"
              id="reservation-buffer-minutes"
              label={t('settings.reservationBufferMinutes')}
              help={t('settings.reservationBufferMinutesHelp')}
              value={bufferMinutes}
              onChange={setBufferMinutes}
              submitted={submitted}
              disabled={!canWriteSystem}
            />

            <NumberSettingField
              settingKey="reservation.cancellationWindowMinutes"
              id="reservation-cancellation-window"
              label={t('settings.reservationCancellationWindowMinutes')}
              help={t('settings.reservationCancellationWindowMinutesHelp')}
              value={cancellationWindowMinutes}
              onChange={setCancellationWindowMinutes}
              submitted={submitted}
              disabled={!canWriteSystem}
            />

            <FormField
              id="reservation-cancellation-fee"
              label={t('settings.reservationCancellationFee', {
                currency: currency ?? '...',
                context: taxBasis,
              })}
              help={t('settings.reservationCancellationFeeHelp', { context: taxBasis })}
              error={submitted ? feeError(cancellationFee, t) : undefined}
            >
              <DecimalInput
                id="reservation-cancellation-fee"
                decimalScale={2}
                value={cancellationFee}
                disabled={!canWriteSystem}
                onChange={setCancellationFee}
              />
            </FormField>

            <NumberSettingField
              settingKey="reservation.maxHours"
              id="reservation-max-hours"
              label={t('settings.reservationMaxHours')}
              help={t('settings.reservationMaxHoursHelp')}
              value={maxHours}
              onChange={setMaxHours}
              submitted={submitted}
              disabled={!canWriteSystem}
            />
          </div>

          <SaveButton access={canWriteSystem} isPending={isPending} />

          {isSuccess && <SavedMessage>{t('settings.reservationSettingsSaved')}</SavedMessage>}
          {isError && <SaveError error={mutation.error} />}
        </form>
      </CardContent>
    </Card>
  );
}
