// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { CopyableId } from '@/components/copyable-id';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { LoadingLogo } from '@/components/loading-logo';
import { AttachButton } from '@/components/attach-button';
import { DetachButton } from '@/components/detach-button';
import { RefundButton } from '@/components/refund-button';
import { VoidButton } from '@/components/void-button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { ErrorState } from '@/components/ui/content-state';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { DetailPage } from '@/components/ui/detail-page';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { paymentMethodLabel } from '@/components/invoices/payment-labels';
import { paymentStatusLabel, paymentStatusTone } from '@/components/payments/payment-list-labels';
import { AllocatePaymentDialog } from '@/components/payments/AllocatePaymentDialog';
import { ReleaseAllocationDialog } from '@/components/payments/ReleaseAllocationDialog';
import { ReversePaymentDialog } from '@/components/payments/ReversePaymentDialog';
import { RecordRefundDialog } from '@/components/payments/RecordRefundDialog';
import {
  receivedPaymentKey,
  type ReceivedPaymentDetail as Payment,
} from '@/components/payments/received-payment-types';
import { useTab } from '@/hooks/use-tab';
import { api, ApiError } from '@/lib/api';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { formatCents } from '@/lib/formatting';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { formatDate, formatDateTime, useUserTimezone } from '@/lib/timezone';

/** The ledger state of a payment, as the Payments list names it. */
export function ledgerStatus(payment: Payment): string {
  if (payment.reversedAt != null) return 'reversed';
  if (payment.method === 'provider' && payment.remainderCents > 0) return 'held';
  if (payment.remainderCents > 0) {
    return payment.allocatedCents > 0 ? 'partially_allocated' : 'unallocated';
  }
  return payment.allocatedCents > 0 ? 'allocated' : 'refunded';
}

/** One recorded payment: amounts, allocations to invoices, refund, reversal and history. */
export function ReceivedPaymentDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const payment = useQuery({
    queryKey: receivedPaymentKey(id),
    queryFn: () => api.get<Payment>(`/v1/received-payments/${encodeURIComponent(id)}`),
    enabled: id !== '',
    retry: false,
  });

  if (payment.isLoading) return <LoadingLogo />;
  if (payment.data == null) {
    const notFound = payment.error instanceof ApiError && payment.error.status === 404;
    return (
      <DetailPage backTo="/payments" title={t('finance.payments.title')}>
        {notFound ? (
          <p className="text-center text-sm text-muted-foreground">
            {t('finance.payments.notFound')}
          </p>
        ) : (
          <ErrorState
            onRetry={() => {
              void payment.refetch();
            }}
          />
        )}
      </DetailPage>
    );
  }
  return <ReceivedPaymentView payment={payment.data} />;
}

type OpenDialog = 'allocate' | 'release' | 'reverse' | 'refund' | null;

function ReceivedPaymentView({ payment }: { payment: Payment }): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const companyTimezone = useCompanyTimezone();
  const canWrite = useHasCompanyWidePermission('payments:write');
  const canReadInvoices = useHasPermission('invoices:read');
  const canReadDrivers = useHasPermission('drivers:read');
  const canReadFleets = useHasPermission('fleets:read');
  const canReadAudit = useHasPermission('audit:read');
  const [activeTab, setActiveTab] = useTab('details');
  const [dialog, setDialog] = useState<OpenDialog>(null);

  const reversed = payment.reversedAt != null;
  const active = payment.allocations.filter((a) => a.releasedAt == null);
  const money = (cents: number): string => formatCents(cents, payment.currency);
  const close = (open: boolean): void => {
    if (!open) setDialog(null);
  };
  const status = ledgerStatus(payment);

  // Card money a payment provider captured is never changed by hand (as the API refuses).
  const editable = canWrite && !reversed && payment.method !== 'provider';
  // Allocating names invoices, so it needs invoices:read too (as the API does).
  const canAllocate = editable && canReadInvoices && payment.remainderCents > 0;
  const canRelease = editable && canReadInvoices && active.length > 0;
  const canRefund = editable && payment.remainderCents > 0;
  const canReverse = editable;

  const actions =
    canAllocate || canRefund || canReverse ? (
      <>
        {canAllocate && (
          <AttachButton
            access={canAllocate}
            size="header"
            label={t('finance.payments.allocate')}
            onClick={() => {
              setDialog('allocate');
            }}
          />
        )}
        {canRefund && (
          <RefundButton
            access={canRefund}
            size="header"
            label={t('finance.payments.refund')}
            onClick={() => {
              setDialog('refund');
            }}
          />
        )}
        {canReverse && (
          <VoidButton
            access={canReverse}
            size="header"
            label={t('finance.payments.reverse')}
            onClick={() => {
              setDialog('reverse');
            }}
          />
        )}
      </>
    ) : undefined;

  const payer =
    payment.payerName == null ? (
      t('finance.payments.noPayer')
    ) : payment.payerFleetId != null && canReadFleets ? (
      <EntityLink className="text-link hover:underline" to={`/fleets/${payment.payerFleetId}`}>
        {payment.payerName}
      </EntityLink>
    ) : payment.payerDriverId != null && canReadDrivers ? (
      <EntityLink className="text-link hover:underline" to={`/drivers/${payment.payerDriverId}`}>
        {payment.payerName}
      </EntityLink>
    ) : (
      payment.payerName
    );

  return (
    <DetailPage
      backTo="/payments"
      title={t('finance.payments.detailTitle', { amount: money(payment.amountCents) })}
      subtitle={<CopyableId id={payment.id} />}
      badges={
        <Badge variant={paymentStatusTone(status)}>{paymentStatusLabel(t, 'ledger', status)}</Badge>
      }
      nav={
        <EntityNavButtons
          resource="received-payments"
          basePath="/payments/received"
          currentId={payment.id}
        />
      }
      actions={actions}
    >
      {reversed && (
        <Alert variant="info">
          <Info aria-hidden="true" />
          <div>
            <AlertTitle>{t('finance.payments.reversedTitle')}</AlertTitle>
            <AlertDescription>
              {t('finance.payments.reversedDescription', {
                date: formatDateTime(payment.reversedAt ?? '', timezone),
                reason: payment.reversedReason ?? '',
              })}
            </AlertDescription>
          </div>
        </Alert>
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="allocations">{t('finance.payments.allocationsTab')}</TabsTrigger>
          {payment.refunds.length > 0 && (
            <TabsTrigger value="refunds">{t('finance.payments.refundsTab')}</TabsTrigger>
          )}
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="details">
          <TabPanel title={t('common.details')}>
            <DescriptionList>
              <DescriptionItem label={t('finance.payments.amount')} valueTestId="payment-amount">
                {money(payment.amountCents)}
              </DescriptionItem>
              <DescriptionItem
                label={t('finance.payments.allocated')}
                valueTestId="payment-allocated"
              >
                {money(payment.allocatedCents)}
              </DescriptionItem>
              <DescriptionItem
                label={t('finance.payments.refunded')}
                valueTestId="payment-refunded"
              >
                {money(payment.refundedCents)}
              </DescriptionItem>
              <DescriptionItem
                label={t('finance.payments.remainder')}
                valueTestId="payment-remainder"
              >
                {money(payment.remainderCents)}
              </DescriptionItem>
              <DescriptionItem label={t('finance.payments.receivedAt')}>
                {formatDate(payment.receivedAt, companyTimezone)}
              </DescriptionItem>
              <DescriptionItem label={t('finance.payments.method')}>
                {paymentMethodLabel(t, payment.method)}
              </DescriptionItem>
              <DescriptionItem label={t('finance.payments.reference')}>
                {payment.reference ?? t('common.na')}
              </DescriptionItem>
              <DescriptionItem label={t('finance.payments.payer')}>{payer}</DescriptionItem>
              <DescriptionItem label={t('finance.payments.note')}>
                {payment.note ?? t('common.na')}
              </DescriptionItem>
              <DescriptionItem label={t('finance.payments.recordedAt')}>
                {formatDateTime(payment.createdAt, timezone)}
              </DescriptionItem>
            </DescriptionList>
          </TabPanel>
        </TabsContent>

        <TabsContent value="allocations">
          <TabPanel
            title={t('finance.payments.allocationsTab')}
            description={t('finance.payments.allocationsDescription')}
            actions={
              canRelease ? (
                <DetachButton
                  access={canRelease}
                  label={t('finance.payments.release')}
                  onClick={() => {
                    setDialog('release');
                  }}
                />
              ) : undefined
            }
            isEmpty={payment.allocations.length === 0}
            emptyMessage={t('finance.payments.noAllocations')}
          >
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('finance.payments.invoice')}</TableHead>
                    <TableHead>{t('finance.payments.allocatedAt')}</TableHead>
                    <TableHead>{t('common.status')}</TableHead>
                    <TableHead>{t('finance.payments.releaseReason')}</TableHead>
                    <TableHead className="text-right">{t('finance.payments.amount')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {payment.allocations.map((allocation) => {
                    const released = allocation.releasedAt != null;
                    return (
                      <TableRow
                        key={allocation.id}
                        data-testid={`allocation-row-${String(allocation.id)}`}
                        {...(canReadInvoices
                          ? {
                              className: 'cursor-pointer',
                              onClick: () => {
                                void navigate(`/invoices/${allocation.invoiceId}`);
                              },
                            }
                          : {})}
                      >
                        <TableCell
                          className={`whitespace-nowrap font-medium ${canReadInvoices ? 'text-link' : ''}`}
                          data-testid="row-click-target"
                        >
                          {allocation.invoiceNumber}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {formatDateTime(allocation.createdAt, timezone)}
                        </TableCell>
                        <TableCell>
                          {released ? (
                            <Badge variant="secondary">
                              {t('invoices.allocationStates.released')}
                            </Badge>
                          ) : (
                            <Badge variant="success">
                              {t('invoices.allocationStates.assigned')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="wrap-anywhere">
                          {allocation.releasedReason ?? t('common.na')}
                        </TableCell>
                        <TableCell
                          className={`whitespace-nowrap text-right ${released ? 'text-muted-foreground' : ''}`}
                        >
                          {money(allocation.amountCents)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </TabPanel>
        </TabsContent>

        {payment.refunds.length > 0 && (
          <TabsContent value="refunds">
            <TabPanel
              title={t('finance.payments.refundsTab')}
              description={t('finance.payments.refundsDescription')}
            >
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('finance.payments.refundDate')}</TableHead>
                      <TableHead>{t('finance.payments.refundReference')}</TableHead>
                      <TableHead>{t('finance.payments.refundRecordedBy')}</TableHead>
                      <TableHead className="text-right">{t('finance.payments.amount')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {payment.refunds.map((refund) => (
                      <TableRow key={refund.id} data-testid={`refund-row-${String(refund.id)}`}>
                        <TableCell className="whitespace-nowrap">
                          {formatDate(refund.refundedAt, companyTimezone)}
                        </TableCell>
                        <TableCell className="wrap-anywhere">
                          {refund.reference ?? t('common.na')}
                        </TableCell>
                        <TableCell>{refund.recordedByName ?? t('common.na')}</TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          {money(refund.amountCents)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </TabPanel>
          </TabsContent>
        )}

        {canReadAudit && (
          <TabsContent value="history">
            <EntityHistoryTab entityType="received_payment" entityId={payment.id} />
          </TabsContent>
        )}
      </Tabs>

      {dialog === 'allocate' && (
        <AllocatePaymentDialog
          paymentId={payment.id}
          currency={payment.currency}
          remainderCents={payment.remainderCents}
          excludeInvoiceIds={active.map((a) => a.invoiceId)}
          onOpenChange={close}
        />
      )}
      {dialog === 'release' && (
        <ReleaseAllocationDialog
          paymentId={payment.id}
          currency={payment.currency}
          allocations={active}
          onOpenChange={close}
        />
      )}
      {dialog === 'refund' && (
        <RecordRefundDialog
          paymentId={payment.id}
          currency={payment.currency}
          receivedAt={payment.receivedAt}
          remainderCents={payment.remainderCents}
          onOpenChange={close}
        />
      )}
      {dialog === 'reverse' && <ReversePaymentDialog paymentId={payment.id} onOpenChange={close} />}
    </DetailPage>
  );
}
