// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { formatCardBrand } from '@evtivity/lib/card-brand';
import { useState } from 'react';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { VoidButton } from '@/components/void-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage, isStateConflict } from '@/lib/error-message';
import { formatCents } from '@/lib/formatting';
import { formatDateTime } from '@/lib/timezone';
import {
  PAYMENT_TERMINALS_KEY,
  paymentTerminalKey,
  txnReasonLabel,
  txnStateLabel,
  txnStateVariant,
  type PaymentTerminal,
  type TerminalTransaction,
} from './payment-terminal-types';

const COLUMN_COUNT = 7;

/**
 * The Payments tab: the terminal's card payments, newest first, each linked to
 * its session and the session's payment. Every payment that is still open, on
 * whatever page of the list, can be voided from its notice above the list.
 */
export function PaymentTerminalPaymentsTab({
  terminal,
  timezone,
}: {
  terminal: PaymentTerminal;
  timezone: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // Releasing a hold needs both, as the void route does.
  const hasTerminalWrite = useHasPermission('paymentTerminals:write');
  const hasPaymentsWrite = useHasPermission('payments:write');
  const canVoid = hasTerminalWrite && hasPaymentsWrite;
  const [voidId, setVoidId] = useState<string | null>(null);
  const { data, isLoading, isError, refetch, page, totalPages, setPage } =
    usePaginatedQuery<TerminalTransaction>(
      [...paymentTerminalKey(terminal.id), 'transactions'],
      `/v1/payment-terminals/${terminal.id}/transactions`,
    );
  // A terminal for several connectors can have several open payments, of any age.
  const { data: open } = useQuery({
    queryKey: [...paymentTerminalKey(terminal.id), 'transactions', 'open'],
    queryFn: () =>
      api.get<{ data: TerminalTransaction[] }>(
        `/v1/payment-terminals/${terminal.id}/transactions?open=true&limit=100`,
      ),
  });

  const voidTxn = useMutation({
    mutationFn: (id: string) =>
      api.post<TerminalTransaction>(`/v1/payment-terminal-transactions/${id}/void`, {}),
    onSuccess: ({ release }) => {
      setVoidId(null);
      const outcome = release ?? 'not_confirmed';
      toast({
        variant: outcome === 'not_confirmed' ? 'warning' : 'success',
        title: t(`paymentTerminals.payments.release.${outcome}`),
      });
    },
    onError: (err) => {
      if (isStateConflict(err)) setVoidId(null);
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PAYMENT_TERMINALS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'payment_terminal'] });
    },
  });

  const na = t('common.na');
  const voided = open?.data.find((txn) => txn.id === voidId);
  // Before the credit card is approved there is no hold to release.
  const voidText =
    voided?.sessionId != null
      ? 'paymentTerminals.payments.voidSessionDescription'
      : voided != null && voided.authorizedCents == null && voided.authorizedAt == null
        ? 'paymentTerminals.payments.voidNoHoldDescription'
        : 'paymentTerminals.payments.voidDescription';

  return (
    <TabPanel
      title={t('paymentTerminals.detail.tabs.payments')}
      description={t('paymentTerminals.payments.description')}
      body="flush"
      bodyClassName="space-y-4"
    >
      {open?.data.map((txn) => (
        <div className="px-6" key={txn.id}>
          <Alert variant="info" data-testid="terminal-open-payment">
            <Info className="h-4 w-4" />
            <AlertDescription>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <span>
                  {t(
                    txn.evseNumber != null && txn.evseNumber > 0
                      ? 'paymentTerminals.payments.openNoticeConnector'
                      : 'paymentTerminals.payments.openNotice',
                    {
                      amount: formatCents(txn.authorizedCents ?? txn.requestedCents, txn.currency),
                      state: txnStateLabel(t, txn.state),
                      number: txn.evseNumber,
                    },
                  )}
                  {txn.sessionId != null && ` ${t('paymentTerminals.payments.paysSession')}`}
                </span>
                {canVoid && (
                  <VoidButton
                    access={canVoid}
                    label={t('paymentTerminals.payments.void')}
                    onClick={() => {
                      setVoidId(txn.id);
                    }}
                  />
                )}
              </div>
            </AlertDescription>
          </Alert>
        </div>
      ))}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('paymentTerminals.payments.columns.started')}</TableHead>
              <TableHead>{t('paymentTerminals.payments.columns.state')}</TableHead>
              <TableHead>{t('paymentTerminals.payments.columns.hold')}</TableHead>
              <TableHead>{t('paymentTerminals.payments.columns.captured')}</TableHead>
              <TableHead>{t('paymentTerminals.payments.columns.card')}</TableHead>
              <TableHead>{t('paymentTerminals.payments.columns.session')}</TableHead>
              <TableHead>{t('paymentTerminals.payments.columns.payment')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <LoadingState />
              </TableStateRow>
            )}
            {isError && !isLoading && (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  onRetry={() => {
                    refetch();
                  }}
                />
              </TableStateRow>
            )}
            {!isLoading && !isError && data?.length === 0 && (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState>{t('paymentTerminals.payments.empty')}</EmptyState>
              </TableStateRow>
            )}
            {data?.map((txn) => (
              <TableRow key={txn.id} data-testid={`terminal-payment-row-${txn.id}`}>
                <TableCell className="whitespace-nowrap">
                  {formatDateTime(txn.requestedAt, timezone)}
                </TableCell>
                <TableCell>
                  <span className="flex flex-col gap-1">
                    <Badge variant={txnStateVariant(txn.state)} className="w-fit">
                      {txnStateLabel(t, txn.state)}
                    </Badge>
                    {txn.failureReason != null && (
                      <span className="text-xs text-muted-foreground wrap-anywhere">
                        {txnReasonLabel(t, txn.failureReason)}
                      </span>
                    )}
                    {txn.release === 'not_confirmed' && (
                      <span className="text-xs text-muted-foreground wrap-anywhere">
                        {t('paymentTerminals.payments.release.not_confirmed')}
                      </span>
                    )}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatCents(txn.authorizedCents ?? txn.requestedCents, txn.currency)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {txn.capturedCents != null ? formatCents(txn.capturedCents, txn.currency) : na}
                  {txn.refundedCents > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {t('paymentTerminals.payments.refunded', {
                        amount: formatCents(txn.refundedCents, txn.currency),
                      })}
                    </span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {txn.cardLast4 != null
                    ? t('paymentTerminals.payments.cardEnding', {
                        brand: formatCardBrand(txn.cardBrand),
                        last4: txn.cardLast4,
                      }).trim()
                    : na}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {txn.sessionId != null ? (
                    <EntityLink
                      fallback={null}
                      to={`/sessions/${txn.sessionId}`}
                      className="text-link hover:underline"
                    >
                      {t('paymentTerminals.payments.openSession')}
                    </EntityLink>
                  ) : (
                    na
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {txn.sessionId != null && txn.paymentRecordId != null ? (
                    <EntityLink
                      fallback={null}
                      to={`/sessions/${txn.sessionId}?tab=payment`}
                      className="text-link hover:underline"
                    >
                      {t('paymentTerminals.payments.openPayment')}
                    </EntityLink>
                  ) : (
                    na
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="px-6 pb-6">
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </div>
      <ConfirmDialog
        open={voidId != null}
        onOpenChange={(next) => {
          if (!next) setVoidId(null);
        }}
        title={t('paymentTerminals.payments.void')}
        description={t(voidText)}
        confirmLabel={t('paymentTerminals.payments.void')}
        isPending={voidTxn.isPending}
        onConfirm={() => {
          if (voidId != null) voidTxn.mutate(voidId);
          return false;
        }}
      />
    </TabPanel>
  );
}
