// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_PAYMENT_TERMS_MAX_DAYS } from '@evtivity/lib/number-settings';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY } from '@evtivity/lib/invoice-payment';
import {
  EINVOICE_FORMATS,
  INVOICE_EINVOICE_DEFAULT_FORMAT_KEY,
  einvoiceDefaultFormat,
} from '@evtivity/lib/einvoice-countries';
import { InvoicePreviewButton } from '@/components/invoice-template/InvoicePreviewButton';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { Select } from '@/components/ui/select';
import { getErrorMessage } from '@/lib/error-message';
import { SavedMessage } from '@/components/saved-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave } from '@/hooks/use-settings-save';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasAllSiteAccess, useHasCompanyWidePermission } from '@/lib/auth';

const PAYMENT_TERMS_KEY = 'invoice.paymentTermsDays';
const DEFAULT_PAYMENT_TERMS_DAYS = 30;
// The settings route accepts at most this (MAX_INVOICE_PAYMENT_TERMS_DAYS).
const RUN_DAY_KEY = 'fleet.invoiceRunDay';
const DEFAULT_RUN_DAY = 1;
// The settings route accepts 1 to this (MAX_FLEET_INVOICE_RUN_DAY): every month has it.
const MAX_RUN_DAY = 28;

interface InvoiceSettingsValues {
  days: number;
  runDay: number;
  attachPdf: boolean;
  /** The default e-invoice format, `''` for none. */
  einvoiceFormat: string;
}

function parseWholeNumber(text: string, min: number, max: number): number | null {
  const value = Number(text);
  if (text.trim() === '' || !Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

interface Props {
  settings: Record<string, unknown> | undefined;
  /** Shown read-only: editing needs access to all sites and the System Settings write permission. */
  readOnly?: boolean;
}

/**
 * Invoice settings: the days from issue to the due date of a new invoice, the
 * day of the month from which the monthly run invoices fleets, the PDF on
 * driver invoice emails, and the e-invoice format every new invoice gets.
 */
export function InvoiceSettings({ settings, readOnly = false }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const hasAllSiteAccess = useHasAllSiteAccess();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [runDayError, setRunDayError] = useState<string | null>(null);
  const loaded = useMemo(() => {
    const stored = settings?.[PAYMENT_TERMS_KEY];
    const storedRunDay = settings?.[RUN_DAY_KEY];
    return {
      days: String(typeof stored === 'number' ? stored : DEFAULT_PAYMENT_TERMS_DAYS),
      runDay: String(typeof storedRunDay === 'number' ? storedRunDay : DEFAULT_RUN_DAY),
      attachPdf: settings?.[INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY] === true,
      einvoiceFormat: einvoiceDefaultFormat(settings?.[INVOICE_EINVOICE_DEFAULT_FORMAT_KEY]) ?? '',
    };
  }, [settings]);
  const [form, setForm, takeNextLoad, base] = useLoadedValues(loaded, () => {
    setError(null);
    setRunDayError(null);
  });
  const saveSettings = useSettingsSave(base);
  const { days, runDay, attachPdf, einvoiceFormat } = form;
  const setDays = (value: string): void => {
    setForm((prev) => ({ ...prev, days: value }));
  };
  const setRunDay = (value: string): void => {
    setForm((prev) => ({ ...prev, runDay: value }));
  };

  const mutation = useMutation({
    mutationFn: (values: InvoiceSettingsValues) =>
      saveSettings(
        {
          [PAYMENT_TERMS_KEY]: values.days,
          [RUN_DAY_KEY]: values.runDay,
          [INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY]: values.attachPdf,
          [INVOICE_EINVOICE_DEFAULT_FORMAT_KEY]: values.einvoiceFormat,
        },
        {
          [PAYMENT_TERMS_KEY]: Number(base.days),
          [RUN_DAY_KEY]: Number(base.runDay),
          [INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY]: base.attachPdf,
          [INVOICE_EINVOICE_DEFAULT_FORMAT_KEY]: base.einvoiceFormat,
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  function handleSave(): void {
    const daysValue = parseWholeNumber(days, 0, INVOICE_PAYMENT_TERMS_MAX_DAYS);
    const runDayValue = parseWholeNumber(runDay, 1, MAX_RUN_DAY);
    setError(
      daysValue == null
        ? t('settings.invoicePaymentTermsDaysInvalid', { max: INVOICE_PAYMENT_TERMS_MAX_DAYS })
        : null,
    );
    setRunDayError(
      runDayValue == null ? t('settings.fleetInvoiceRunDayInvalid', { max: MAX_RUN_DAY }) : null,
    );
    if (daysValue == null || runDayValue == null) return;
    const sent = form;
    mutation.mutate(
      { days: daysValue, runDay: runDayValue, attachPdf, einvoiceFormat },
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
        <CardTitle>{t('settings.invoiceSettings')}</CardTitle>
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
            id="invoice-payment-terms-days"
            label={t('settings.invoicePaymentTermsDays')}
            help={t('settings.invoicePaymentTermsDaysHelp')}
            error={error != null ? error : undefined}
            className="sm:max-w-sm"
          >
            <Input
              id="invoice-payment-terms-days"
              type="number"
              min={0}
              max={INVOICE_PAYMENT_TERMS_MAX_DAYS}
              step="1"
              value={days}
              disabled={readOnly}
              onChange={(e) => {
                setDays(e.target.value);
              }}
            />
          </FormField>

          <FormField
            id="fleet-invoice-run-day"
            label={t('settings.fleetInvoiceRunDay')}
            help={t('settings.fleetInvoiceRunDayHelp')}
            error={runDayError != null ? runDayError : undefined}
            className="sm:max-w-sm"
          >
            <Input
              id="fleet-invoice-run-day"
              type="number"
              min={1}
              max={MAX_RUN_DAY}
              step="1"
              value={runDay}
              disabled={readOnly}
              onChange={(e) => {
                setRunDay(e.target.value);
              }}
            />
          </FormField>

          <SettingToggleRow
            id="invoice-attach-pdf"
            label={t('settings.invoiceAttachPdf')}
            description={t('settings.invoiceAttachPdfHelp')}
            checked={attachPdf}
            disabled={readOnly}
            onCheckedChange={(checked) => {
              setForm((prev) => ({ ...prev, attachPdf: checked }));
            }}
          />

          <FormField
            id="invoice-einvoice-default-format"
            label={t('settings.invoiceEInvoiceDefaultFormat')}
            help={t('settings.invoiceEInvoiceDefaultFormatHelp')}
            className="sm:max-w-sm"
          >
            <Select
              id="invoice-einvoice-default-format"
              value={einvoiceFormat}
              disabled={readOnly}
              onChange={(e) => {
                setForm((prev) => ({
                  ...prev,
                  einvoiceFormat: einvoiceDefaultFormat(e.target.value) ?? '',
                }));
              }}
            >
              <option value="">{t('settings.invoiceEInvoiceDefaultFormatNone')}</option>
              {EINVOICE_FORMATS.map((format) => (
                <option key={format} value={format}>
                  {t(`invoices.einvoice.formats.${format}`)}
                </option>
              ))}
            </Select>
          </FormField>

          {readOnly && (
            <p className="text-sm text-muted-foreground">
              {hasAllSiteAccess
                ? t('settings.systemSettingsReadOnly')
                : t('settings.companyWideSettingsReadOnly')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!readOnly && <SaveButton access={canWriteSystem} isPending={mutation.isPending} />}
            <InvoicePreviewButton sourcesOverride={{}} />
          </div>

          {mutation.isSuccess && <SavedMessage>{t('settings.invoiceSettingsSaved')}</SavedMessage>}
          {mutation.isError && (
            <SaveError>
              {getErrorMessage(mutation.error, t, 'settings.invoiceSettingsSaveFailed')}
            </SaveError>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
