// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { PREVIEW_SAMPLES } from '@/lib/invoice-templates';
import type { PreviewSample } from '@/lib/invoice-templates';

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
  const debounced = useDebouncedValue(number.trim(), 500);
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
    notFound: kind === 'invoice' && debounced !== '' && lookup.isSuccess && match == null,
  };
}

/**
 * Picks the data the preview renders; a real invoice only with `payments:read`.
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
  const canReadInvoices = useHasPermission('payments:read');
  const { kind, setKind, number, setNumber, notFound } = state;

  return (
    <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
      {languagePicker}
      <div className="space-y-2">
        <Label htmlFor="invoice-preview-source">{t('invoiceTemplates.preview.source')}</Label>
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
      </div>
      {kind === 'invoice' && (
        <div className="space-y-2">
          <Label htmlFor="invoice-preview-number">
            {t('invoiceTemplates.preview.invoiceNumber')}
          </Label>
          <Input
            id="invoice-preview-number"
            value={number}
            autoComplete="off"
            onChange={(e) => {
              setNumber(e.target.value);
            }}
          />
          {notFound && (
            <p className="text-sm text-destructive">
              {t('invoiceTemplates.preview.invoiceNotFound')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
