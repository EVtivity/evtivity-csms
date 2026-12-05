// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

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
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { SavedMessage } from '@/components/saved-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';

const PAYMENT_TERMS_KEY = 'invoice.paymentTermsDays';
const DEFAULT_PAYMENT_TERMS_DAYS = 30;
// The settings route accepts at most this (MAX_INVOICE_PAYMENT_TERMS_DAYS).
const MAX_PAYMENT_TERMS_DAYS = 365;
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
  /** Shown read-only: the settings are company-wide (all-site access to edit). */
  readOnly?: boolean;
}

/**
 * Invoice settings: the days from issue to the due date of a new invoice, the
 * day of the month from which the monthly run invoices fleets, the PDF on
 * driver invoice emails, and the e-invoice format every new invoice gets.
 */
export function InvoiceSettings({ settings, readOnly = false }: Props): React.JSX.Element {
  const { t } = useTranslation();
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
  const [form, setForm, takeNextLoad] = useLoadedValues(loaded, () => {
    setError(null);
    setRunDayError(null);
  });
  const { days, runDay, attachPdf, einvoiceFormat } = form;
  const setDays = (value: string): void => {
    setForm((prev) => ({ ...prev, days: value }));
  };
  const setRunDay = (value: string): void => {
    setForm((prev) => ({ ...prev, runDay: value }));
  };

  const mutation = useMutation({
    mutationFn: async (values: InvoiceSettingsValues) => {
      await api.put(`/v1/settings/${PAYMENT_TERMS_KEY}`, { value: values.days });
      await api.put(`/v1/settings/${RUN_DAY_KEY}`, { value: values.runDay });
      await api.put(`/v1/settings/${INVOICE_ATTACH_PDF_TO_DRIVER_EMAIL_KEY}`, {
        value: values.attachPdf,
      });
      await api.put(`/v1/settings/${INVOICE_EINVOICE_DEFAULT_FORMAT_KEY}`, {
        value: values.einvoiceFormat,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  function handleSave(): void {
    const daysValue = parseWholeNumber(days, 0, MAX_PAYMENT_TERMS_DAYS);
    const runDayValue = parseWholeNumber(runDay, 1, MAX_RUN_DAY);
    setError(
      daysValue == null
        ? t('settings.invoicePaymentTermsDaysInvalid', { max: MAX_PAYMENT_TERMS_DAYS })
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
          <div className="space-y-2 sm:max-w-sm">
            <Label htmlFor="invoice-payment-terms-days" className="leading-6">
              {t('settings.invoicePaymentTermsDays')}
            </Label>
            <Input
              id="invoice-payment-terms-days"
              type="number"
              min={0}
              max={MAX_PAYMENT_TERMS_DAYS}
              step="1"
              value={days}
              aria-invalid={error != null}
              disabled={readOnly}
              onChange={(e) => {
                setDays(e.target.value);
              }}
            />
            {error != null && <p className="text-sm text-destructive">{error}</p>}
            <p className="text-xs text-muted-foreground">
              {t('settings.invoicePaymentTermsDaysHelp')}
            </p>
          </div>

          <div className="space-y-2 sm:max-w-sm">
            <Label htmlFor="fleet-invoice-run-day" className="leading-6">
              {t('settings.fleetInvoiceRunDay')}
            </Label>
            <Input
              id="fleet-invoice-run-day"
              type="number"
              min={1}
              max={MAX_RUN_DAY}
              step="1"
              value={runDay}
              aria-invalid={runDayError != null}
              disabled={readOnly}
              onChange={(e) => {
                setRunDay(e.target.value);
              }}
            />
            {runDayError != null && <p className="text-sm text-destructive">{runDayError}</p>}
            <p className="text-xs text-muted-foreground">{t('settings.fleetInvoiceRunDayHelp')}</p>
          </div>

          <div className="flex items-start gap-3">
            <ConfirmToggle
              id="invoice-attach-pdf"
              label={t('settings.invoiceAttachPdf')}
              checked={attachPdf}
              disabled={readOnly}
              aria-describedby="invoice-attach-pdf-help"
              onCheckedChange={(checked) => {
                setForm((prev) => ({ ...prev, attachPdf: checked }));
              }}
              className="mt-0.5"
            />
            <div className="space-y-1">
              <Label htmlFor="invoice-attach-pdf">{t('settings.invoiceAttachPdf')}</Label>
              <p id="invoice-attach-pdf-help" className="text-xs text-muted-foreground">
                {t('settings.invoiceAttachPdfHelp')}
              </p>
            </div>
          </div>

          <div className="space-y-2 sm:max-w-sm">
            <Label htmlFor="invoice-einvoice-default-format" className="leading-6">
              {t('settings.invoiceEInvoiceDefaultFormat')}
            </Label>
            <Select
              id="invoice-einvoice-default-format"
              value={einvoiceFormat}
              disabled={readOnly}
              aria-describedby="invoice-einvoice-default-format-help"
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
            <p id="invoice-einvoice-default-format-help" className="text-xs text-muted-foreground">
              {t('settings.invoiceEInvoiceDefaultFormatHelp')}
            </p>
          </div>

          {readOnly ? (
            <p className="text-sm text-muted-foreground">
              {t('settings.companyWideSettingsReadOnly')}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <SaveButton isPending={mutation.isPending} />
              <InvoicePreviewButton sourcesOverride={{}} />
            </div>
          )}

          {mutation.isSuccess && <SavedMessage>{t('settings.invoiceSettingsSaved')}</SavedMessage>}
          {mutation.isError && (
            <p className="text-sm text-destructive">
              {getErrorMessage(mutation.error, t, 'settings.invoiceSettingsSaveFailed')}
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
