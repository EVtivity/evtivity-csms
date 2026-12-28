// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { driverTone } from '@evtivity/lib/record-status';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { DownloadButton } from '@/components/download-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorCard } from '@/components/ui/error-card';
import { useToast } from '@/components/ui/toast';
import { PageHeader } from '@/components/PageHeader';
import { LoadingLogo } from '@/components/loading-logo';
import { api, ApiError } from '@/lib/api';
import { formatCents, formatDay, formatEnergy, formatTaxPercent } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';
import { getErrorMessage } from '@/lib/error-message';
import {
  billToLines,
  downloadInvoiceEInvoice,
  downloadInvoicePdf,
  invoiceDiscountTotals,
  isDiscountedLine,
  lineListNet,
} from '@/lib/invoices';
import type { PortalInvoiceDetail } from '@/lib/invoices';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';

/** One of the driver's invoices or credit notes (GET /v1/portal/invoices/:id) with its PDF. */
export function InvoiceDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const timezone = useDriverTimezone();
  const { toast } = useToast();
  const [downloading, setDownloading] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['portal-invoice', id],
    queryFn: () => api.get<PortalInvoiceDetail>(`/v1/portal/invoices/${id}`),
    staleTime: 60_000,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });

  async function handleDownload(invoice: PortalInvoiceDetail): Promise<void> {
    setDownloading(true);
    try {
      await downloadInvoicePdf(invoice);
    } catch (err) {
      toast({ variant: 'destructive', title: getErrorMessage(err, t, 'invoices.downloadFailed') });
    } finally {
      setDownloading(false);
    }
  }

  async function handleEInvoiceDownload(invoice: PortalInvoiceDetail): Promise<void> {
    setDownloading(true);
    try {
      await downloadInvoiceEInvoice(invoice);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'invoices.einvoiceDownloadFailed'),
      });
    } finally {
      setDownloading(false);
    }
  }

  if (isLoading) return <LoadingLogo />;

  if (data == null) {
    const notFound = error instanceof ApiError && error.status === 404;
    return (
      <div className="space-y-4">
        <PageHeader title={t('invoices.title')} backTo="/account/invoices" />
        <ErrorCard
          className="mx-auto"
          message={notFound ? t('invoices.notFound') : t('invoices.loadFailed')}
        />
      </div>
    );
  }

  const invoice = data;
  const discountTotals = invoiceDiscountTotals(invoice.lineItems);
  const title = invoice.kind === 'credit_note' ? t('invoices.creditNote') : t('invoices.invoice');
  const billTo = billToLines(invoice.billTo);

  return (
    <div className="space-y-4">
      <PageHeader title={`${title} ${invoice.invoiceNumber}`} backTo="/account/invoices" />

      <Card>
        <CardContent className="space-y-3 p-6">
          <div className="flex items-center justify-between">
            <Badge variant={driverTone('invoice', invoice.status)}>
              {t(`invoices.status.${invoice.status}`)}
            </Badge>
            <span className="text-lg font-bold">
              {formatCents(invoice.totalCents, invoice.currency)}
            </span>
          </div>
          {invoice.viaFleetName != null && (
            <p className="text-sm text-muted-foreground">
              {t('invoices.viaFleet', { fleet: invoice.viaFleetName })}
            </p>
          )}
          {invoice.periodStart != null && invoice.periodEnd != null && (
            <DescriptionItem
              label={t('invoices.period')}
            >{`${formatDay(invoice.periodStart)} - ${formatDay(invoice.periodEnd)}`}</DescriptionItem>
          )}
          {invoice.issuedAt != null && (
            <DescriptionItem label={t('invoices.issued')}>
              {formatDay(invoice.issuedAt, timezone)}
            </DescriptionItem>
          )}
          {invoice.dueAt != null && invoice.status === 'issued' && (
            <DescriptionItem label={t('invoices.due')}>
              {formatDay(invoice.dueAt, timezone)}
            </DescriptionItem>
          )}
          {invoice.paidAt != null && (
            <DescriptionItem label={t('invoices.paidOn')}>
              {formatDay(invoice.paidAt, timezone)}
            </DescriptionItem>
          )}
          {invoice.creditedInvoice != null && (
            <p className="text-sm">
              <Link
                to={`/account/invoices/${invoice.creditedInvoice.id}`}
                className="text-link hover:underline"
              >
                {t('invoices.credits', { number: invoice.creditedInvoice.invoiceNumber })}
              </Link>
            </p>
          )}
          {invoice.creditNote != null && (
            <p className="text-sm">
              <Link
                to={`/account/invoices/${invoice.creditNote.id}`}
                className="text-link hover:underline"
              >
                {t('invoices.creditedBy', { number: invoice.creditNote.invoiceNumber })}
              </Link>
            </p>
          )}
          {invoice.creditReason != null && invoice.creditReason !== '' && (
            <DescriptionItem label={t('invoices.reason')}>{invoice.creditReason}</DescriptionItem>
          )}
          <DownloadButton
            label={t('invoices.downloadPdf')}
            fullWidth
            disabled={downloading}
            onClick={() => {
              void handleDownload(invoice);
            }}
            testId="invoice-download-pdf"
          />
          {invoice.einvoiceFormat != null && (
            <DownloadButton
              label={t('invoices.downloadEInvoice')}
              fullWidth
              disabled={downloading}
              onClick={() => {
                void handleEInvoiceDownload(invoice);
              }}
              testId="invoice-download-einvoice"
            />
          )}
        </CardContent>
      </Card>

      {billTo.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t('invoices.billTo')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm" data-testid="invoice-bill-to">
            {billTo.map((line, index) => (
              <p key={index}>{line}</p>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('invoices.items')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="-mx-2">
            {invoice.lineItems.map((line) => (
              <div
                key={line.id}
                className="flex flex-wrap justify-between gap-x-4 gap-y-1 rounded-md px-2 py-2 text-sm even:bg-muted/40"
                data-testid={`invoice-line-${String(line.id)}`}
              >
                <div className="min-w-0">
                  <p className="font-medium">{line.description}</p>
                  {(line.sessionDate != null ||
                    line.stationName != null ||
                    line.energyWh != null) && (
                    <p className="text-xs text-muted-foreground">
                      {[
                        line.sessionDate != null ? formatDay(line.sessionDate) : null,
                        line.stationName,
                        line.energyWh != null ? formatEnergy(line.energyWh) : null,
                      ]
                        .filter((part) => part != null)
                        .join(' · ')}
                    </p>
                  )}
                </div>
                <span className="shrink-0 font-medium">
                  {formatCents(lineListNet(line), invoice.currency)}
                </span>
                {isDiscountedLine(line) && (
                  <div
                    className="flex basis-full justify-between gap-4 pl-4 text-xs text-muted-foreground"
                    data-testid={`invoice-line-discount-${String(line.id)}`}
                  >
                    <span className="min-w-0">
                      {t('invoices.discountRow', { label: line.discountLabel ?? '' })}
                    </span>
                    <span className="shrink-0">
                      {formatCents(-(line.discountCents ?? 0), invoice.currency)}
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
          <DescriptionList className="space-y-2 border-t border-border pt-3">
            {discountTotals != null && (
              <>
                <DescriptionItem label={t('invoices.listSubtotal')}>
                  {formatCents(discountTotals.listSubtotalCents, invoice.currency)}
                </DescriptionItem>
                <DescriptionItem label={t('invoices.discountsTotal')}>
                  {formatCents(-discountTotals.discountsTotalCents, invoice.currency)}
                </DescriptionItem>
              </>
            )}
            <DescriptionItem label={t('invoices.net')}>
              {formatCents(invoice.subtotalCents, invoice.currency)}
            </DescriptionItem>
            {invoice.taxBreakdown.map((tax) => (
              <DescriptionItem
                key={tax.taxRate}
                label={t('sessionDetail.taxAdded', { rate: formatTaxPercent(tax.taxRate) })}
              >
                {formatCents(tax.taxCents, invoice.currency)}
              </DescriptionItem>
            ))}
            <DescriptionItem label={t('invoices.total')}>
              {formatCents(invoice.totalCents, invoice.currency)}
            </DescriptionItem>
          </DescriptionList>
        </CardContent>
      </Card>
    </div>
  );
}
