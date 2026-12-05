// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { EINVOICE_FORMATS } from '@evtivity/lib/einvoice-countries';
import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { ApiError } from '@/lib/api';
import { API_BASE_URL } from '@/lib/config';
import { getErrorMessage } from '@/lib/error-message';

/** The e-invoice an issue decided on, as GET /v1/invoices/:id answers it. */
export interface InvoiceEInvoice {
  format: EInvoiceFormat;
  status: 'ready' | 'missing';
  reason: 'mandate' | 'choice';
}

export interface EInvoiceCardProps {
  invoice: { id: string; invoiceNumber: string; status: string };
  einvoice: InvoiceEInvoice | null | undefined;
}

function fileNameOf(res: Response, fallback: string): string {
  const header = res.headers.get('content-disposition') ?? '';
  return /filename="([^"]+)"/.exec(header)?.[1] ?? fallback;
}

/** Downloads the stored e-invoice of an invoice in a format (made on the first download). */
export async function downloadEInvoice(
  invoice: { id: string; invoiceNumber: string },
  format: EInvoiceFormat,
): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/v1/invoices/${invoice.id}/einvoice?format=${format}`, {
    credentials: 'include',
  });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  const blob = await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fileNameOf(res, `${invoice.invoiceNumber}-${format}`);
  link.click();
  URL.revokeObjectURL(link.href);
}

/** The invoice's e-invoice: its state and downloads in the decided or another format. */
export function EInvoiceCard({ invoice, einvoice }: EInvoiceCardProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [format, setFormat] = useState<EInvoiceFormat>(einvoice?.format ?? 'zugferd');
  const [pending, setPending] = useState(false);
  if (invoice.status === 'draft') return null;

  function download(target: EInvoiceFormat): void {
    setPending(true);
    void downloadEInvoice(invoice, target)
      .catch((err: unknown) => {
        toast({
          variant: 'destructive',
          title: getErrorMessage(err, t, 'invoices.einvoice.downloadFailed'),
        });
      })
      .finally(() => {
        setPending(false);
      });
  }

  return (
    <Card className="print-hidden" data-testid="invoice-einvoice">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle>{t('invoices.einvoice.title')}</CardTitle>
        {einvoice != null && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={einvoice.status === 'ready' ? 'success' : 'warning'}>
              {t(`invoices.einvoice.${einvoice.status}`)}
            </Badge>
            <Badge variant="outline">{t(`invoices.einvoice.reasons.${einvoice.reason}`)}</Badge>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {einvoice != null ? (
          <div className="space-y-2">
            <p className="font-medium">{t(`invoices.einvoice.formats.${einvoice.format}`)}</p>
            {einvoice.status === 'missing' && (
              <p className="text-muted-foreground">{t('invoices.einvoice.missingHelp')}</p>
            )}
            <Button
              disabled={pending}
              onClick={() => {
                download(einvoice.format);
              }}
            >
              <Download className="h-4 w-4" />
              {t('invoices.einvoice.download')}
            </Button>
          </div>
        ) : (
          <p className="text-muted-foreground">{t('invoices.einvoice.none')}</p>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 space-y-2 sm:max-w-xs">
            <Label htmlFor="einvoice-format">{t('invoices.einvoice.downloadAs')}</Label>
            <Select
              id="einvoice-format"
              value={format}
              onChange={(e) => {
                setFormat(EINVOICE_FORMATS.find((f) => f === e.target.value) ?? 'zugferd');
              }}
            >
              {EINVOICE_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {t(`invoices.einvoice.formats.${f}`)}
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant="outline"
            disabled={pending}
            aria-label={`${t('invoices.einvoice.downloadAs')}: ${t(`invoices.einvoice.formats.${format}`)}`}
            onClick={() => {
              download(format);
            }}
          >
            <Download className="h-4 w-4" />
            {t('invoices.download')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('invoices.einvoice.deliveryNote')}</p>
      </CardContent>
    </Card>
  );
}
