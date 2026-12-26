// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { Badge } from '@/components/ui/badge';
import { DownloadButton } from '@/components/download-button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { ApiError } from '@/lib/api';
import { API_BASE_URL } from '@/lib/config';
import { getErrorMessage } from '@/lib/error-message';

/** The e-invoice frozen at issue, as GET /v1/invoices/:id answers it. */
export interface InvoiceEInvoice {
  format: EInvoiceFormat;
  status: 'ready' | 'missing';
  /** `mandate` and `choice` name the decisions of invoices issued by earlier builds. */
  reason: 'default' | 'mandate' | 'choice';
}

/** Why the invoice got no e-invoice although a default format was set at issue. */
export type EInvoiceNotApplicable = 'buyer_country' | 'buyer_endpoint';

export interface EInvoiceCardProps {
  invoice: { id: string; invoiceNumber: string; status: string };
  einvoice: InvoiceEInvoice | null | undefined;
  notApplicable?: EInvoiceNotApplicable | null | undefined;
  /** On a credit note: the invoice it credits, whose e-invoice decision it follows. */
  creditedInvoiceNumber?: string | undefined;
}

function fileNameOf(res: Response, fallback: string): string {
  const header = res.headers.get('content-disposition') ?? '';
  return /filename="([^"]+)"/.exec(header)?.[1] ?? fallback;
}

/** Downloads the e-invoice frozen on an invoice at issue (made on the first download). */
export async function downloadEInvoice(
  invoice: { id: string; invoiceNumber: string },
  format: EInvoiceFormat,
): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/v1/invoices/${invoice.id}/einvoice`, {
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

/** The invoice's e-invoice: its state and one download in the format frozen at issue. */
export function EInvoiceCard({
  invoice,
  einvoice,
  notApplicable,
  creditedInvoiceNumber,
}: EInvoiceCardProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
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
    <Card data-testid="invoice-einvoice">
      <CardHeader
        variant="actions"
        title={t('invoices.einvoice.title')}
        actions={
          einvoice != null && (
            <>
              <Badge variant={einvoice.status === 'ready' ? 'success' : 'warning'}>
                {t(`invoices.einvoice.${einvoice.status}`)}
              </Badge>
              <Badge variant="outline">{t(`invoices.einvoice.reasons.${einvoice.reason}`)}</Badge>
            </>
          )
        }
      />
      <CardContent className="space-y-4 text-sm">
        {einvoice != null ? (
          <div className="space-y-2">
            <p className="font-medium">{t(`invoices.einvoice.formats.${einvoice.format}`)}</p>
            {einvoice.status === 'missing' && (
              <p className="text-muted-foreground">{t('invoices.einvoice.missingHelp')}</p>
            )}
            <DownloadButton
              variant="default"
              label={t('invoices.einvoice.download')}
              disabled={pending}
              onClick={() => {
                download(einvoice.format);
              }}
            />
          </div>
        ) : (
          <p className="text-muted-foreground">
            {notApplicable != null
              ? t(`invoices.einvoice.notApplicable.${notApplicable}`)
              : creditedInvoiceNumber != null
                ? t('invoices.einvoice.noneCreditNote', { invoice: creditedInvoiceNumber })
                : t('invoices.einvoice.none')}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{t('invoices.einvoice.deliveryNote')}</p>
      </CardContent>
    </Card>
  );
}
