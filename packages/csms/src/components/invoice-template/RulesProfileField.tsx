// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { toIso3166Alpha2 } from '@evtivity/load-rules/country';
import { INVOICE_RULES_CHOICES } from '@evtivity/lib/invoice-rules';
import type { InvoiceRulesChoice } from '@evtivity/lib/invoice-rules';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { Select } from '@/components/ui/select';
import { uiLocale } from '@/lib/formatting';
import { FormField } from '@/components/ui/form-field';

interface Props {
  document: InvoiceTemplateDocument;
  companyCountry: string | null;
  onChange: (document: InvoiceTemplateDocument) => void;
  disabled?: boolean;
}

/** The company country's name in the UI language, or null when none is set. */
export function countryName(country: string | null): string | null {
  const code = toIso3166Alpha2(country);
  if (code == null) return null;
  return new Intl.DisplayNames([uiLocale()], { type: 'region' }).of(code) ?? code;
}

/** The invoice rules profile the template is checked against: automatic from the company country, or one chosen. */
export function RulesProfileField({
  document,
  companyCountry,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const country = countryName(companyCountry);
  return (
    <FormField id="invoice-rules-profile" label={t('invoiceTemplates.rules.profile')}>
      <Select
        id="invoice-rules-profile"
        value={document.rulesProfile}
        disabled={disabled}
        onChange={(e) => {
          onChange({ ...document, rulesProfile: e.target.value as InvoiceRulesChoice });
        }}
      >
        {INVOICE_RULES_CHOICES.map((choice) => (
          <option key={choice} value={choice}>
            {choice !== 'auto'
              ? t(`invoiceTemplates.rules.profiles.${choice}`)
              : country != null
                ? t('invoiceTemplates.rules.profiles.auto', { country })
                : t('invoiceTemplates.rules.profiles.autoNone')}
          </option>
        ))}
      </Select>
    </FormField>
  );
}
