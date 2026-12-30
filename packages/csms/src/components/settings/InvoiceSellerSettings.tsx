// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ParseKeys } from 'i18next';
import {
  COMPANY_EINVOICE_ENDPOINT_ID_KEY,
  COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
  COMPANY_INVOICE_EMAIL_KEY,
  COMPANY_INVOICE_PHONE_KEY,
  COMPANY_REGISTRATION_NUMBER_KEY,
  COMPANY_TAX_NUMBER_KEY,
  COMPANY_TAX_NUMBER_LABEL_KEY,
  COMPANY_VAT_ID_KEY,
  COMPANY_VAT_ID_LABEL_KEY,
  INVOICE_SELLER_MAX_LENGTHS,
  INVOICE_SELLER_SETTING_KEYS,
  normalizeInvoiceSellerSetting,
} from '@evtivity/lib/invoice-seller';
import type { InvoiceSellerSettingKey } from '@evtivity/lib/invoice-seller';
import { InvoicePreviewButton } from '@/components/invoice-template/InvoicePreviewButton';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { SavedMessage } from '@/components/saved-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave, type SettingsTogether } from '@/hooks/use-settings-save';
import { api } from '@/lib/api';
import { InvoiceComplianceNotice } from '@/components/invoices/InvoiceComplianceNotice';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

type SellerValues = Record<InvoiceSellerSettingKey, string>;

/** The scheme and the ID name one address: they are never stored one without the other. */
const EINVOICE_ENDPOINT: SettingsTogether = {
  keys: [COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY, COMPANY_EINVOICE_ENDPOINT_ID_KEY],
  save: (next) =>
    api.put('/v1/settings/einvoice-endpoint', {
      scheme: next[COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY],
      id: next[COMPANY_EINVOICE_ENDPOINT_ID_KEY],
    }),
};

interface FieldSpec {
  key: InvoiceSellerSettingKey;
  id: string;
  label: ParseKeys;
  help?: ParseKeys;
  type?: 'email' | 'tel';
}

const FIELDS: FieldSpec[] = [
  {
    key: COMPANY_VAT_ID_KEY,
    id: 'invoice-seller-vat-id',
    label: 'settings.invoiceSellerVatId',
    help: 'settings.invoiceSellerVatIdHelp',
  },
  {
    key: COMPANY_VAT_ID_LABEL_KEY,
    id: 'invoice-seller-vat-id-label',
    label: 'settings.invoiceSellerVatIdLabel',
    help: 'settings.invoiceSellerVatIdLabelHelp',
  },
  {
    key: COMPANY_TAX_NUMBER_KEY,
    id: 'invoice-seller-tax-number',
    label: 'settings.invoiceSellerTaxNumber',
    help: 'settings.invoiceSellerTaxNumberHelp',
  },
  {
    key: COMPANY_TAX_NUMBER_LABEL_KEY,
    id: 'invoice-seller-tax-number-label',
    label: 'settings.invoiceSellerTaxNumberLabel',
    help: 'settings.invoiceSellerTaxNumberLabelHelp',
  },
  {
    key: COMPANY_REGISTRATION_NUMBER_KEY,
    id: 'invoice-seller-registration-number',
    label: 'settings.invoiceSellerRegistrationNumber',
  },
  {
    key: COMPANY_INVOICE_EMAIL_KEY,
    id: 'invoice-seller-email',
    label: 'settings.invoiceSellerEmail',
    type: 'email',
  },
  {
    key: COMPANY_INVOICE_PHONE_KEY,
    id: 'invoice-seller-phone',
    label: 'settings.invoiceSellerPhone',
    type: 'tel',
  },
  {
    key: COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
    id: 'invoice-seller-einvoice-endpoint-scheme',
    label: 'settings.invoiceSellerEndpointScheme',
    help: 'settings.invoiceSellerEndpointSchemeHelp',
  },
  {
    key: COMPANY_EINVOICE_ENDPOINT_ID_KEY,
    id: 'invoice-seller-einvoice-endpoint-id',
    label: 'settings.invoiceSellerEndpointId',
    help: 'settings.invoiceSellerEndpointIdHelp',
  },
];

function storedValues(settings: Record<string, unknown> | undefined): SellerValues {
  const values = {} as SellerValues;
  for (const key of INVOICE_SELLER_SETTING_KEYS) {
    const stored = settings?.[key];
    values[key] = typeof stored === 'string' ? stored : '';
  }
  return values;
}

interface Props {
  settings: Record<string, unknown> | undefined;
}

function filled(settings: Record<string, unknown> | undefined, key: string): boolean {
  const value = settings?.[key];
  return typeof value === 'string' && value.trim() !== '';
}

/** What the stored seller settings lack of the content German VAT law asks for on an invoice. */
export function sellerSettingsProblems(settings: Record<string, unknown> | undefined): string[] {
  if (settings == null) return [];
  const problems: string[] = [];
  if (!filled(settings, 'company.name')) problems.push('seller_name_missing');
  if (!filled(settings, 'company.street') || !filled(settings, 'company.city')) {
    problems.push('seller_address_missing');
  }
  if (!filled(settings, COMPANY_VAT_ID_KEY) && !filled(settings, COMPANY_TAX_NUMBER_KEY)) {
    problems.push('seller_tax_id_missing');
  }
  return problems;
}

/**
 * The seller details printed in the "From" block of invoice and credit note
 * PDFs under the company name and address: VAT ID and tax number, each with
 * an optional label, company
 * registration number, invoice contact email and phone. Users without
 * `settings.system:write` or all-site access see the values but cannot
 * change them.
 */
export function InvoiceSellerSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWrite = useHasCompanyWidePermission('settings.system:write');
  const [submitted, setSubmitted] = useState(false);
  const loaded = useMemo(() => storedValues(settings), [settings]);
  const [values, setValues, takeNextLoad, base] = useLoadedValues<SellerValues>(loaded, () => {
    setSubmitted(false);
  });
  const saveSettings = useSettingsSave(base, EINVOICE_ENDPOINT);

  const mutation = useMutation({
    mutationFn: (next: SellerValues) => saveSettings(next, base),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['branding'] });
    },
  });

  const normalized = {} as Record<InvoiceSellerSettingKey, string | null>;
  for (const key of INVOICE_SELLER_SETTING_KEYS) {
    normalized[key] = normalizeInvoiceSellerSetting(key, values[key]);
  }
  // The e-invoice endpoint is a scheme and an ID, both or neither: the empty one is wrong.
  const scheme = normalized[COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY];
  const endpointId = normalized[COMPANY_EINVOICE_ENDPOINT_ID_KEY];
  let missingOfPair: InvoiceSellerSettingKey | null = null;
  if (scheme === '' && endpointId !== '') missingOfPair = COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY;
  if (endpointId === '' && scheme !== '') missingOfPair = COMPANY_EINVOICE_ENDPOINT_ID_KEY;
  const invalid =
    missingOfPair != null || INVOICE_SELLER_SETTING_KEYS.some((key) => normalized[key] == null);
  const sourcesOverride: Record<string, unknown> = {};
  for (const key of INVOICE_SELLER_SETTING_KEYS) {
    const value = normalized[key];
    if (value != null) sourcesOverride[key] = value;
  }

  function errorFor(key: InvoiceSellerSettingKey): string | null {
    if (!submitted) return null;
    if (key === missingOfPair) return t('settings.invoiceSellerEndpointPairMissing');
    if (normalized[key] != null) return null;
    if (key === COMPANY_VAT_ID_KEY) return t('settings.invoiceSellerVatIdInvalid');
    if (key === COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY) {
      return t('settings.invoiceSellerEndpointSchemeInvalid');
    }
    if (key === COMPANY_INVOICE_EMAIL_KEY) {
      const trimmed = values[key].trim();
      if (trimmed.length <= INVOICE_SELLER_MAX_LENGTHS[key]) {
        return t('settings.invoiceSellerEmailInvalid');
      }
    }
    return t('settings.invoiceSellerInvalid', { max: INVOICE_SELLER_MAX_LENGTHS[key] });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.invoiceSeller')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(true);
            if (!canWrite || invalid) return;
            const next = {} as SellerValues;
            for (const key of INVOICE_SELLER_SETTING_KEYS) next[key] = normalized[key] ?? '';
            const sent = values;
            mutation.mutate(next, {
              onSuccess: () => {
                takeNextLoad(sent);
              },
            });
          }}
          noValidate
          className="space-y-4"
        >
          <p className="text-sm text-muted-foreground">{t('settings.invoiceSellerDescription')}</p>
          <InvoiceComplianceNotice problems={sellerSettingsProblems(settings)} scope="settings" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
            {FIELDS.map((field) => {
              const error = errorFor(field.key);
              return (
                <FormField
                  key={field.key}
                  id={field.id}
                  label={t(field.label)}
                  help={field.help != null ? t(field.help) : undefined}
                  error={error}
                >
                  <Input
                    id={field.id}
                    type={field.type ?? 'text'}
                    value={values[field.key]}
                    disabled={!canWrite}
                    onChange={(e) => {
                      setValues((prev) => ({ ...prev, [field.key]: e.target.value }));
                    }}
                  />
                </FormField>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2">
            {canWrite && <SaveButton access={canWrite} isPending={mutation.isPending} />}
            <InvoicePreviewButton sourcesOverride={sourcesOverride} />
          </div>
          {mutation.isSuccess && <SavedMessage>{t('settings.invoiceSellerSaved')}</SavedMessage>}
          {mutation.isError && (
            <SaveError>
              {getErrorMessage(mutation.error, t, 'settings.invoiceSellerSaveFailed')}
            </SaveError>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
