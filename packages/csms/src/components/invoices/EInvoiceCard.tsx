// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { Badge } from '@/components/ui/badge';
import { DownloadButton } from '@/components/download-button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { type ApiError, getApiErrorCode } from '@/lib/api';
import { apiFileName, downloadApiFile } from '@/lib/csv-download';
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

/** Downloads the e-invoice frozen on an invoice at issue (made on the first download). */
export async function downloadEInvoice(
  invoice: { id: string; invoiceNumber: string },
  format: EInvoiceFormat,
): Promise<void> {
  await downloadApiFile(`/v1/invoices/${invoice.id}/einvoice`, (headers) =>
    apiFileName(headers, `${invoice.invoiceNumber}-${format}`),
  );
}

/** What the e-invoice lacks, from the refusal of its download (`EINVOICE_DATA_INCOMPLETE`). */
function missingData(err: unknown): string[] {
  if (getApiErrorCode(err) !== 'EINVOICE_DATA_INCOMPLETE') return [];
  const { details } = (err as ApiError).body as { details?: { problems?: unknown } };
  const problems = details?.problems;
  return Array.isArray(problems) ? problems.filter((p) => typeof p === 'string') : [];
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
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  if (invoice.status === 'draft') return null;

  function download(target: EInvoiceFormat): void {
    setPending(true);
    setMissing([]);
    void downloadEInvoice(invoice, target)
      .then(() => {
        // The first download makes the file: the card then says Ready.
        void queryClient.invalidateQueries({ queryKey: ['invoices', invoice.id] });
      })
      .catch((err: unknown) => {
        setMissing(missingData(err));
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
            {missing.length > 0 && (
              <div role="alert" data-testid="einvoice-missing-data">
                <p>{t('invoices.einvoice.missingData')}</p>
                <ul className="list-disc pl-5">
                  {missing.map((problem) => (
                    <li key={problem}>{t(`invoices.einvoice.problems.${problem}`, problem)}</li>
                  ))}
                </ul>
              </div>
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
