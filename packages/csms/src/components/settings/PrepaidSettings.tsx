// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DecimalInput } from '@/components/ui/decimal-input';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave, type SettingEntries } from '@/hooks/use-settings-save';
import { getErrorMessage } from '@/lib/error-message';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { SavedMessage } from '@/components/saved-message';
import {
  centsToMajorInput,
  formatCurrencyAmount,
  parseMajorInputToCents,
} from '@evtivity/lib/currency';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasAllSiteAccess, useHasCompanyWidePermission } from '@/lib/auth';

const THRESHOLD_KEY = 'prepaid.lowCreditThresholdCents';
const DEFAULT_THRESHOLD_CENTS = 500;
// The settings route accepts at most this (MAX_PREPAID_LOW_CREDIT_THRESHOLD_CENTS).
const MAX_THRESHOLD_CENTS = 100_000_000;

interface Props {
  settings: Record<string, unknown> | undefined;
  /** Shown read-only: the settings are company-wide (all-site access to edit). */
  readOnly?: boolean;
}

/**
 * Prepaid card settings: the balance below which a debit sends the driver the
 * low credit notice (`prepaid.LowCredit`). 0 turns the notice off.
 */
export function PrepaidSettings({ settings, readOnly = false }: Props): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  const { currency } = useCompanyCurrency();
  // Typed in the currency (major units), stored in cents.
  const storedThreshold = settings?.[THRESHOLD_KEY];
  const loaded = useMemo(
    () => ({
      threshold: centsToMajorInput(
        typeof storedThreshold === 'number' ? storedThreshold : DEFAULT_THRESHOLD_CENTS,
      ),
    }),
    [storedThreshold],
  );
  const [error, setError] = useState<string | null>(null);
  // A settings reload replaces the value only while it is unedited.
  const [values, setValues, takeNextLoad, base] = useLoadedValues(loaded, () => {
    setError(null);
  });
  const { threshold } = values;
  const setThreshold = (value: string): void => {
    setValues({ threshold: value });
  };

  const saveSettings = useSettingsSave(base);
  const mutation = useMutation({
    mutationFn: ({ next, previous }: { next: SettingEntries; previous: SettingEntries }) =>
      saveSettings(next, previous),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  function handleSave(): void {
    const cents = parseMajorInputToCents(threshold);
    if (cents == null || cents < 0) {
      setError(t('settings.prepaidLowCreditThresholdInvalid'));
      return;
    }
    if (cents > MAX_THRESHOLD_CENTS) {
      setError(
        t('settings.prepaidLowCreditThresholdTooHigh', {
          max:
            currency != null
              ? formatCurrencyAmount(MAX_THRESHOLD_CENTS, currency, i18n.language)
              : centsToMajorInput(MAX_THRESHOLD_CENTS),
        }),
      );
      return;
    }
    setError(null);
    const sent = { threshold };
    mutation.mutate(
      {
        next: { [THRESHOLD_KEY]: cents },
        previous: { [THRESHOLD_KEY]: parseMajorInputToCents(base.threshold) },
      },
      {
        onSuccess: () => {
          takeNextLoad(sent);
        },
      },
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.prepaidSettings')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!readOnly) handleSave();
          }}
          noValidate
          className="space-y-4"
        >
          <FormField
            id="prepaid-low-credit-threshold"
            label={t('settings.prepaidLowCreditThreshold', { currency: currency ?? '...' })}
            help={t('settings.prepaidLowCreditThresholdHelp')}
            error={error != null ? error : undefined}
            className="sm:max-w-sm"
          >
            <DecimalInput
              id="prepaid-low-credit-threshold"
              decimalScale={2}
              value={threshold}
              disabled={readOnly}
              onChange={setThreshold}
            />
          </FormField>

          {readOnly ? (
            <p className="text-sm text-muted-foreground">
              {hasAllSiteAccess
                ? t('settings.systemSettingsReadOnly')
                : t('settings.companyWideSettingsReadOnly')}
            </p>
          ) : (
            <SaveButton access={canWriteSystem} isPending={mutation.isPending} />
          )}

          {mutation.isSuccess && <SavedMessage>{t('settings.prepaidSettingsSaved')}</SavedMessage>}
          {mutation.isError && (
            <SaveError>
              {t('settings.prepaidSettingsSaveFailed')} {getErrorMessage(mutation.error, t)}
            </SaveError>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
