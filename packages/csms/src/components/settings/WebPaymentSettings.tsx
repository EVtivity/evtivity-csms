// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  QR_CODE_QUALITIES,
  WEB_PAYMENT_HOLD_ENABLED_KEY,
  WEB_PAYMENT_HOLD_SECONDS_KEY,
  WEB_PAYMENT_HOLD_SECONDS_RANGE,
  WEB_PAYMENT_QR_LENGTH_KEY,
  WEB_PAYMENT_QR_LENGTH_RANGE,
  WEB_PAYMENT_QR_QUALITY_KEY,
  WEB_PAYMENT_QR_VALIDITY_KEY,
  WEB_PAYMENT_QR_VALIDITY_RANGE,
  resolveWebPaymentSettings,
} from '@evtivity/lib/web-payment-settings';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { SectionHeading } from '@/components/ui/section-heading';
import { Select } from '@/components/ui/select';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave, type SettingEntries } from '@/hooks/use-settings-save';
import { useHasAllSiteAccess, useHasCompanyWidePermission } from '@/lib/auth';

interface Props {
  settings: Record<string, unknown> | undefined;
  /** Shown read-only: the settings are company-wide (all-site access to edit). */
  readOnly?: boolean;
}

interface FormValues {
  holdEnabled: boolean;
  holdSeconds: string;
  validity: string;
  length: string;
  quality: string;
}

function wholeNumberIn(value: string, range: { min: number; max: number }): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= range.min && n <= range.max ? n : null;
}

/**
 * Dynamic QR code settings (OCPP 2.1 C25): the EVSE hold after a valid scan
 * (NotifyWebPaymentStarted) and the defaults the station card uses when an
 * operator enables dynamic QR codes or rotates the secret.
 */
export function WebPaymentSettings({ settings, readOnly = false }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  const stored = useMemo(() => resolveWebPaymentSettings(settings ?? {}), [settings]);
  const loaded = useMemo<FormValues>(
    () => ({
      holdEnabled: stored.holdEnabled,
      holdSeconds: String(stored.holdSeconds),
      validity: String(stored.qrValiditySeconds),
      length: String(stored.qrLength),
      quality: stored.qrCodeQuality ?? '',
    }),
    [stored],
  );
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [values, setValues, takeNextLoad, base] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
  });

  const saveSettings = useSettingsSave(base);
  const mutation = useMutation({
    mutationFn: ({ next, previous }: { next: SettingEntries; previous: SettingEntries }) =>
      saveSettings(next, previous),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const holdSeconds = wholeNumberIn(values.holdSeconds, WEB_PAYMENT_HOLD_SECONDS_RANGE);
  const validity = wholeNumberIn(values.validity, WEB_PAYMENT_QR_VALIDITY_RANGE);
  const length = wholeNumberIn(values.length, WEB_PAYMENT_QR_LENGTH_RANGE);

  function update(patch: Partial<FormValues>): void {
    setValues({ ...values, ...patch });
    mutation.reset();
  }

  function handleSave(): void {
    setHasSubmitted(true);
    if (holdSeconds == null || validity == null || length == null) return;
    const next: SettingEntries = {
      [WEB_PAYMENT_HOLD_ENABLED_KEY]: values.holdEnabled,
      [WEB_PAYMENT_HOLD_SECONDS_KEY]: holdSeconds,
      [WEB_PAYMENT_QR_VALIDITY_KEY]: validity,
      [WEB_PAYMENT_QR_LENGTH_KEY]: length,
      [WEB_PAYMENT_QR_QUALITY_KEY]: values.quality,
    };
    const previous: SettingEntries = {
      [WEB_PAYMENT_HOLD_ENABLED_KEY]: base.holdEnabled,
      [WEB_PAYMENT_HOLD_SECONDS_KEY]: Number(base.holdSeconds),
      [WEB_PAYMENT_QR_VALIDITY_KEY]: Number(base.validity),
      [WEB_PAYMENT_QR_LENGTH_KEY]: Number(base.length),
      [WEB_PAYMENT_QR_QUALITY_KEY]: base.quality,
    };
    const sent = { ...values };
    mutation.mutate(
      { next, previous },
      {
        onSuccess: () => {
          takeNextLoad(sent);
        },
      },
    );
  }

  const showError = (invalid: boolean, message: string): string | undefined =>
    hasSubmitted && invalid ? message : undefined;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.webPayments.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!readOnly) handleSave();
          }}
          noValidate
          className="space-y-6"
        >
          <p className="text-sm text-muted-foreground">{t('settings.webPayments.description')}</p>

          <div className="space-y-4">
            <SectionHeading title={t('settings.webPayments.holdTitle')} />
            <CheckboxField
              id="web-payments-hold-enabled"
              label={t('settings.webPayments.holdEnabled')}
              help={t('settings.webPayments.holdEnabledHelp')}
              checked={values.holdEnabled}
              disabled={readOnly}
              onChange={(e) => {
                update({ holdEnabled: e.target.checked });
              }}
            />
            <FormField
              id="web-payments-hold-seconds"
              label={t('settings.webPayments.holdSeconds')}
              help={t('settings.webPayments.holdSecondsHelp')}
              error={showError(holdSeconds == null, t('settings.webPayments.holdSecondsInvalid'))}
              className="sm:max-w-sm"
            >
              <Input
                id="web-payments-hold-seconds"
                type="number"
                inputMode="numeric"
                value={values.holdSeconds}
                disabled={readOnly}
                onChange={(e) => {
                  update({ holdSeconds: e.target.value });
                }}
              />
            </FormField>
          </div>

          <div className="space-y-4">
            <SectionHeading
              title={t('settings.webPayments.defaultsTitle')}
              description={t('settings.webPayments.defaultsHelp')}
            />
            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-3">
              <FormField
                id="web-payments-validity"
                label={t('settings.webPayments.validity')}
                help={t('settings.webPayments.validityHelp')}
                error={showError(validity == null, t('settings.webPayments.validityInvalid'))}
              >
                <Input
                  id="web-payments-validity"
                  type="number"
                  inputMode="numeric"
                  value={values.validity}
                  disabled={readOnly}
                  onChange={(e) => {
                    update({ validity: e.target.value });
                  }}
                />
              </FormField>
              <FormField
                id="web-payments-length"
                label={t('settings.webPayments.length')}
                help={t('settings.webPayments.lengthHelp')}
                error={showError(length == null, t('settings.webPayments.lengthInvalid'))}
              >
                <Input
                  id="web-payments-length"
                  type="number"
                  inputMode="numeric"
                  value={values.length}
                  disabled={readOnly}
                  onChange={(e) => {
                    update({ length: e.target.value });
                  }}
                />
              </FormField>
              <FormField
                id="web-payments-quality"
                label={t('settings.webPayments.quality')}
                help={t('settings.webPayments.qualityHelp')}
              >
                <Select
                  id="web-payments-quality"
                  value={values.quality}
                  disabled={readOnly}
                  onChange={(e) => {
                    update({ quality: e.target.value });
                  }}
                >
                  <option value="">{t('settings.webPayments.qualityStationDefault')}</option>
                  {QR_CODE_QUALITIES.map((q) => (
                    <option key={q} value={q}>
                      {t(`settings.webPayments.quality${q}`)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
          </div>

          {readOnly ? (
            <p className="text-sm text-muted-foreground">
              {hasAllSiteAccess
                ? t('settings.systemSettingsReadOnly')
                : t('settings.companyWideSettingsReadOnly')}
            </p>
          ) : (
            <SaveButton access={canWriteSystem} isPending={mutation.isPending} />
          )}
          {mutation.isSuccess && <SavedMessage>{t('settings.webPayments.saved')}</SavedMessage>}
          {mutation.isError && <SaveError error={mutation.error} />}
        </form>
      </CardContent>
    </Card>
  );
}
