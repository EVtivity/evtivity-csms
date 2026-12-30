// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { listSearchText } from '@evtivity/lib/list-search';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { PREVIEW_SAMPLES } from '@/lib/invoice-templates';
import type { PreviewSample } from '@/lib/invoice-templates';
import { FormField } from '@/components/ui/form-field';

/** What the preview renders: a sample kind, or a real invoice by its id. */
export type PreviewSource = { sample: PreviewSample } | { invoiceId: string } | null;

interface InvoiceRow {
  id: string;
  invoiceNumber: string;
}

export interface PreviewSourceState {
  kind: PreviewSample | 'invoice';
  setKind: (kind: PreviewSample | 'invoice') => void;
  number: string;
  setNumber: (number: string) => void;
  /** What to render; null while a real invoice number matches nothing yet. */
  source: PreviewSource;
  notFound: boolean;
}

/** The preview data choice: a sample invoice, or a real one found by its number. */
export function usePreviewSource(): PreviewSourceState {
  const [kind, setKind] = useState<PreviewSample | 'invoice'>('driver');
  const [number, setNumber] = useState('');
  const debounced = useDebouncedValue(listSearchText(number.trim()), 500);
  const lookup = useQuery({
    queryKey: ['invoices', 'by-number', debounced],
    queryFn: () =>
      api.get<{ data: InvoiceRow[] }>(
        `/v1/invoices?search=${encodeURIComponent(debounced)}&limit=10`,
      ),
    enabled: kind === 'invoice' && debounced !== '',
  });
  const match =
    lookup.data?.data.find((i) => i.invoiceNumber.toLowerCase() === debounced.toLowerCase()) ??
    null;
  const source: PreviewSource =
    kind !== 'invoice' ? { sample: kind } : match != null ? { invoiceId: match.id } : null;
  return {
    kind,
    setKind,
    number,
    setNumber,
    source,
    notFound: kind === 'invoice' && debounced !== '' && lookup.data != null && match == null,
  };
}

/**
 * Picks the data the preview renders; a real invoice only with `invoices:read`.
 * `languagePicker` sits first in the row (the editor's invoice language).
 */
export function PreviewSourcePicker({
  state,
  languagePicker,
}: {
  state: PreviewSourceState;
  languagePicker?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const canReadInvoices = useHasPermission('invoices:read');
  const { kind, setKind, number, setNumber, notFound } = state;

  return (
    <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
      {languagePicker}
      <FormField id="invoice-preview-source" label={t('invoiceTemplates.preview.source')}>
        <Select
          id="invoice-preview-source"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as PreviewSample | 'invoice');
          }}
        >
          {PREVIEW_SAMPLES.map((s) => (
            <option key={s} value={s}>
              {t(`invoiceTemplates.preview.samples.${s}`)}
            </option>
          ))}
          {canReadInvoices && (
            <option value="invoice">{t('invoiceTemplates.preview.samples.invoice')}</option>
          )}
        </Select>
      </FormField>
      {kind === 'invoice' && (
        <FormField
          id="invoice-preview-number"
          label={t('invoiceTemplates.preview.invoiceNumber')}
          error={notFound ? t('invoiceTemplates.preview.invoiceNotFound') : undefined}
        >
          <Input
            id="invoice-preview-number"
            value={number}
            autoComplete="off"
            onChange={(e) => {
              setNumber(e.target.value);
            }}
          />
        </FormField>
      )}
    </div>
  );
}
