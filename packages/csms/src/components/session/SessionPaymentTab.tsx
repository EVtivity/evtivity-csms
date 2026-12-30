// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, RotateCcw } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UnusableCardConfirm, unusableCardOf } from '@/components/payments/UnusableCardConfirm';
import { refundTries, type RefundTry } from '@/components/payments/refund-tries';
import { ledgerErrorMessage } from '@/components/payments/use-ledger-try';
import { RefundButton } from '@/components/refund-button';
import { EntityLink } from '@/components/entity-link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState } from '@/components/ui/content-state';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { parseMajorInputToCents } from '@evtivity/lib/currency';
import { api } from '@/lib/api';
import { paymentFailureText } from '@/lib/payment-failure-text';
import { formatDateTime } from '@/lib/timezone';
import { SessionNoPaymentReason, type NoPaymentReasonContext } from './SessionNoPaymentReason';
import { SessionOwedNotice, type SessionOwed } from './SessionOwedNotice';
import { SessionPaymentAttention, type AttentionPayment } from './SessionPaymentAttention';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/** One entry of the refund ledger (payment_records.provider_refunds). */
export interface ProviderRefund {
  refundId: string;
  amountCents: number;
  state: 'pending' | 'succeeded' | 'failed';
  requestedAt: string;
  settledAt?: string;
  /** An amount an earlier release refunded: its reference is made up. */
  kind?: 'earlier';
}

export interface PaymentRecord extends AttentionPayment {
  id: number;
  status: string;
  paymentSource: string;
  currency: string;
  preAuthAmountCents: number | null;
  capturedAmountCents: number | null;
  refundedAmountCents: number;
  /** What can still be refunded (the server counts refunds that are pending or unanswered). */
  refundableCents: number;
  failureReason: string | null;
  /** Operation an asynchronous provider (Adyen) has not confirmed yet. */
  pendingOperation?: 'capture' | 'cancel' | 'adjust' | null;
  providerRefunds?: ProviderRefund[];
}

const PENDING_OPERATION_I18N = {
  capture: 'sessions.pendingOperation.capture',
  cancel: 'sessions.pendingOperation.cancel',
  adjust: 'sessions.pendingOperation.adjust',
} as const;

const REFUND_STATE_I18N = {
  pending: 'sessions.refundState.pending',
  succeeded: 'sessions.refundState.succeeded',
  failed: 'sessions.refundState.failed',
} as const;

const REFUND_STATE_VARIANT = {
  pending: 'warning',
  succeeded: 'success',
  failed: 'destructive',
} as const;

const PAYMENT_STATUS_I18N: Record<string, string> = {
  pending: 'payments.statuses.pending',
  pre_authorized: 'payments.statuses.pre_authorized',
  captured: 'payments.statuses.captured',
  failed: 'payments.statuses.failed',
  cancelled: 'payments.statuses.cancelled',
  refunded: 'payments.statuses.refunded',
  partially_refunded: 'payments.statuses.partially_refunded',
};

const PAYMENT_SOURCE_I18N: Record<string, string> = {
  web_portal: 'payments.sources.web_portal',
  guest: 'payments.sources.guest',
  prepaid: 'payments.sources.prepaid',
  ocpp_terminal: 'payments.sources.ocpp_terminal',
  terminal: 'payments.sources.terminal',
  operator: 'payments.sources.operator',
};

function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 text-sm">
      <span className="text-muted-foreground shrink-0 w-32">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** A capture or release at a payment terminal that has no answer (`terminalAttention`). */
export interface TerminalAttention {
  state: 'capture_requested' | 'void_requested' | 'authorized';
  amountCents: number;
  currency: string;
}

export interface SessionPaymentTabProps {
  sessionId: string;
  payment: PaymentRecord | null;
  canRefund: boolean;
  formatCents: (cents: number | null | undefined, currency: string) => string;
  timezone: string;
  /**
   * Reuse for another payment record (a reservation fee): the card title,
   * the refund endpoint, the query to refresh after a refund, and whether the
   * pre-authorization row applies. Defaults are the session's.
   */
  title?: string;
  refundPath?: string;
  /** What the refund window says it pays back; default the payment of the session. */
  refundDescription?: string;
  invalidateKey?: readonly unknown[];
  showPreAuth?: boolean;
  /** Why the session has no payment record, shown under the empty state. */
  noPaymentReason?: NoPaymentReasonContext | null;
  /** What the driver still owes, with the invoice that collects it. */
  owed?: SessionOwed | null;
  /** What waits for the payment provider: not owed, and on no invoice until it is known. */
  waitingCents?: number;
  /** The final cost of the session, for the actions of a payment that needs an operator. */
  costCents?: number;
  /** The paid invoice that collected the session after its own payment failed. */
  paidInvoiceId?: string | null;
  /** The invoice the session is on, for a notice that speaks of it. */
  invoiceId?: string | null;
  /** A payment at a payment terminal that has no answer for a day. */
  terminal?: TerminalAttention | null;
}

export function SessionPaymentTab({
  sessionId,
  payment,
  canRefund,
  formatCents,
  timezone,
  title,
  refundPath,
  refundDescription,
  invalidateKey,
  showPreAuth = true,
  noPaymentReason,
  owed,
  waitingCents = 0,
  costCents = 0,
  paidInvoiceId,
  invoiceId,
  terminal,
}: SessionPaymentTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [showRefund, setShowRefund] = useState(false);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundError, setRefundError] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [reasonError, setReasonError] = useState('');

  const path = refundPath ?? `/v1/sessions/${sessionId}/refund`;
  const refundMutation = useMutation({
    mutationFn: (sent: RefundTry) =>
      api.post<{ refundStatus?: 'succeeded' | 'pending' }>(path, sent.body),
    onError: (error, sent) => {
      refundTries.failed(error, sent);
    },
    // Also after a failure: a provider may have refunded a part before it refused the rest.
    onSettled: () => queryClient.invalidateQueries({ queryKey: invalidateKey ?? ['sessions'] }),
    onSuccess: (result, sent) => {
      // An asynchronous provider (Adyen) confirms the refund later by webhook.
      if (result.refundStatus === 'pending') {
        toast({ title: t('sessions.refundPending'), variant: 'success' });
      }
      refundTries.succeeded(sent);
      setShowRefund(false);
      setRefundAmount('');
    },
  });

  function handleRefundConfirm(): boolean {
    if (payment == null) return false;
    const remaining = payment.refundableCents;
    const reason = refundReason.trim();
    const values = [refundAmount, reason];
    if (reason === '') {
      setReasonError(t('sessions.refundReasonRequired'));
      return false;
    }

    // Never "everything" because the field is empty: a full refund is the full amount.
    if (refundAmount.trim() === '') {
      setRefundError(t('validation.required'));
      return false;
    }

    const cents = parseMajorInputToCents(refundAmount);
    if (cents == null || cents <= 0) {
      setRefundError(t('sessions.refundAmountInvalid'));
      return false;
    }
    // After a lost answer the refund may be made: what is left says nothing about its repeat.
    if (cents > remaining && !refundTries.repeats(path, values)) {
      setRefundError(t('sessions.refundExceedsRemaining'));
      return false;
    }
    setRefundError('');
    // Closes with the answer (`onSuccess`): a refused refund keeps the amount and the reason.
    refundMutation.mutate(refundTries.next(path, values, { amountCents: cents, reason }));
    return false;
  }

  const attention = payment != null && (
    <SessionPaymentAttention
      sessionId={sessionId === '' ? null : sessionId}
      payment={payment}
      waitingCents={waitingCents}
      costCents={costCents}
      timezone={timezone}
      embedded={owed != null}
      refreshKey={invalidateKey}
      invoiceId={invoiceId}
    />
  );

  return (
    <>
      <TabPanel title={title ?? t('sessions.payment')}>
        {owed != null ? (
          // One notice for one amount: why it is open, and the ways to collect it.
          <SessionOwedNotice sessionId={sessionId} owed={owed}>
            {attention}
          </SessionOwedNotice>
        ) : (
          attention
        )}
        {terminal != null && (
          <Alert variant="warning" className="mb-4 items-start" data-testid="terminal-attention">
            <AlertTriangle className="mt-0.5 h-4 w-4" aria-hidden="true" />
            <div className="flex-1 space-y-2">
              <AlertTitle className="leading-snug">
                {t('sessions.paymentAttention.needsYou')}
              </AlertTitle>
              <AlertDescription>
                {t(`sessions.paymentAttention.terminal.${terminal.state}`, {
                  amount: formatCents(terminal.amountCents, terminal.currency),
                })}
              </AlertDescription>
            </div>
          </Alert>
        )}
        {paidInvoiceId != null && (
          <Alert variant="success" className="mb-4" data-testid="session-paid-by-invoice">
            <CheckCircle2 className="h-4 w-4" />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{t('sessions.paidByInvoice')}</span>
              <EntityLink
                fallback={null}
                to={`/invoices/${paidInvoiceId}`}
                className="text-link hover:underline"
              >
                {t('sessions.noPaymentReason.viewInvoice')}
              </EntityLink>
            </AlertDescription>
          </Alert>
        )}
        {payment == null ? (
          <div className="space-y-4">
            {noPaymentReason != null && <SessionNoPaymentReason {...noPaymentReason} />}
            <EmptyState>{t('sessions.noPayment')}</EmptyState>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Row label={t('payments.paymentStatus')}>
                <Badge variant={operatorTone('payment', payment.status)}>
                  {t(
                    (PAYMENT_STATUS_I18N[payment.status] ??
                      payment.status) as 'payments.statuses.pending',
                    payment.status,
                  )}
                </Badge>
              </Row>
              <Row label={t('sessions.paymentSource')}>
                {t(
                  (PAYMENT_SOURCE_I18N[payment.paymentSource] ??
                    payment.paymentSource) as 'payments.sources.operator',
                  payment.paymentSource,
                )}
              </Row>
              {showPreAuth && (
                <Row label={t('sessions.preAuthAmount')}>
                  {formatCents(payment.preAuthAmountCents, payment.currency)}
                </Row>
              )}
              <Row label={t('sessions.capturedAmount')}>
                {formatCents(payment.capturedAmountCents, payment.currency)}
              </Row>
              <Row label={t('sessions.refundedAmount')}>
                {formatCents(payment.refundedAmountCents, payment.currency)}
              </Row>
              {payment.pendingOperation != null && (
                <Row label={t('sessions.providerConfirmation')}>
                  <Badge variant="warning">
                    {t(PENDING_OPERATION_I18N[payment.pendingOperation])}
                  </Badge>
                </Row>
              )}
              {payment.failureReason != null && (
                <Row label={t('sessions.failureReason')}>
                  <span className="text-destructive">
                    {paymentFailureText(payment.failureReason, t)}
                  </span>
                </Row>
              )}
            </div>
            {payment.providerRefunds != null && payment.providerRefunds.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium">{t('sessions.providerRefunds')}</p>
                <ul className="space-y-1">
                  {payment.providerRefunds.map((refund) => (
                    <li key={refund.refundId} className="flex flex-wrap items-center gap-2 text-sm">
                      <span>{formatCents(refund.amountCents, payment.currency)}</span>
                      <Badge variant={REFUND_STATE_VARIANT[refund.state]}>
                        {t(REFUND_STATE_I18N[refund.state])}
                      </Badge>
                      <span className="text-muted-foreground">
                        {formatDateTime(refund.settledAt ?? refund.requestedAt, timezone)}
                      </span>
                      {refund.kind == null && (
                        <span className="font-mono text-xs text-muted-foreground">
                          {refund.refundId}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {payment.pendingOperation === 'capture' && (
              <p className="text-sm text-muted-foreground">
                {t('sessions.refundAfterConfirmation')}
              </p>
            )}
            {canRefund && (
              <RefundButton
                access={canRefund}
                label={t('sessions.refund')}
                onClick={() => {
                  const remaining = payment.refundableCents;
                  setRefundAmount((remaining / 100).toFixed(2));
                  setRefundReason('');
                  refundMutation.reset();
                  setShowRefund(true);
                }}
              />
            )}
          </div>
        )}
      </TabPanel>

      <UnusableCardConfirm
        error={refundMutation.error}
        isPending={refundMutation.isPending}
        onConfirm={() => {
          const sent = refundMutation.variables;
          if (sent != null) {
            refundMutation.mutate({ ...sent, body: { ...sent.body, acceptUnusableCard: true } });
          }
        }}
        onCancel={refundMutation.reset}
      />

      <ConfirmDialog
        open={showRefund && unusableCardOf(refundMutation.error) == null}
        isPending={refundMutation.isPending}
        onOpenChange={(open) => {
          if (!open) {
            setShowRefund(false);
            setRefundAmount('');
            setRefundError('');
            setReasonError('');
            refundTries.closed(path);
            refundMutation.reset();
          }
        }}
        title={t('sessions.refundConfirm')}
        description={refundDescription ?? t('sessions.refundDescription')}
        confirmLabel={t('sessions.refundConfirm')}
        confirmIcon={<RotateCcw className="h-4 w-4" />}
        onConfirm={handleRefundConfirm}
      >
        <div className="space-y-4">
          <FormField
            id="session-refund-amount"
            label={t('sessions.refundAmount')}
            error={refundError !== '' ? refundError : undefined}
          >
            <DecimalInput
              id="session-refund-amount"
              decimalScale={2}
              value={refundAmount}
              onChange={(value) => {
                setRefundAmount(value);
                setRefundError('');
              }}
            />
          </FormField>
          <FormField
            id="session-refund-reason"
            label={t('sessions.refundReason')}
            error={reasonError !== '' ? reasonError : undefined}
          >
            <Textarea
              id="session-refund-reason"
              maxLength={500}
              value={refundReason}
              onChange={(e) => {
                setRefundReason(e.target.value);
                setReasonError('');
              }}
            />
          </FormField>
          {refundMutation.isError && (
            <SaveError>{ledgerErrorMessage(refundMutation.error, t)}</SaveError>
          )}
        </div>
      </ConfirmDialog>
    </>
  );
}
